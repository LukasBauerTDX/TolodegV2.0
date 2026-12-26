// Local network only: stands in for Jupiter and GeckoTerminal, which know nothing but mainnet.
// It lists two made-up tokens in pools the app does not know and routes through them, answering
// in the format of the real services. Stop with Ctrl-C.
//   npm run mock-jupiter
//   export JUPITER_URL=http://127.0.0.1:8788 GECKO_URL=http://127.0.0.1:8788/api/v2 \
//     WIDGET_URL=http://127.0.0.1:8788/plugin-v1.js TOKEN_LIST=deployments/mock-tokens.json
import { PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Candle } from "../app/src/lib/api.ts";
import { quoteExactIn, withSlippage } from "../app/src/lib/math.ts";
import { MoonSwapClient, SOL, feeBps, reservesOf, type Token } from "../app/src/lib/moonswap.ts";
import { connect, loadWallet, requireLocalnet } from "./common.ts";
import { ensureListed, tradeAtRandom } from "./market.ts";

requireLocalnet();
const PORT = Number(process.env.PORT ?? 8788);
/** The API that indexes the pools; charts are made from it. */
const API_URL = process.env.API_URL ?? "http://127.0.0.1:8787/api";
const SOL_USD = 200;

const connection = await connect();
const admin = loadWallet();
const client = new MoonSwapClient(connection);
const config = (await client.config())!;
const [msw] = await client.tokens([config.mswMint]);
const markets = await ensureListed(
  connection,
  client,
  admin,
  [
    { name: "Demo Orbit", symbol: "ORBIT", poolTokens: 3_000_000n, poolSol: 9_000n },
    { name: "Demo Nova", symbol: "NOVA", poolTokens: 900_000_000n, poolSol: 6_000n },
  ],
);
const tokens = markets.map((m) => m.token);
mkdirSync("deployments", { recursive: true });
writeFileSync(
  "deployments/mock-tokens.json",
  JSON.stringify(tokens.map((t) => ({ mint: t.mint.toBase58(), symbol: t.symbol, name: t.name }))),
);

/** What the real `/build` answers for a swap against SOL. */
async function build(query: URLSearchParams) {
  const get = (name: string) => query.get(name) ?? "";
  const find = (mint: string) => [SOL, ...tokens].find((t) => t.mint.toBase58() === mint);
  const [from, to] = [find(get("inputMint")), find(get("outputMint"))];
  if (!from || !to || (from === SOL) === (to === SOL)) return null;
  const [token, isBuy] = from === SOL ? [to, true] : [from, false];
  const pool = (await client.pool(token.mint))!;
  const quote = quoteExactIn(isBuy, BigInt(get("amount")), reservesOf(pool), feeBps(config));
  if (!quote) return null;
  const output = isBuy ? quote.token : quote.sol;
  const minimum = withSlippage(output, BigInt(get("slippageBps")));
  const taker = new PublicKey(get("taker"));
  const swap = await client.swap(taker, token, isBuy, quote, BigInt(get("slippageBps")), config, msw!);
  const receiver = get("nativeDestinationAccount");
  if (receiver)
    swap.push(
      SystemProgram.transfer({
        fromPubkey: taker,
        toPubkey: new PublicKey(receiver),
        lamports: minimum,
      }),
    );
  const [limit, price, ...rest] = swap.map(toJson);
  const main = rest.findIndex((ix) => ix.programId === client.program.programId.toBase58());
  return {
    inAmount: get("amount"),
    outAmount: String(output),
    otherAmountThreshold: String(minimum),
    computeBudgetInstructions: [limit, price],
    setupInstructions: rest.slice(0, main),
    swapInstruction: rest[main],
    cleanupInstruction: null,
    otherInstructions: rest.slice(main + 1),
    addressesByLookupTableAddress: null,
  };
}
const toJson = (ix: TransactionInstruction) => ({
  programId: ix.programId.toBase58(),
  accounts: ix.keys.map((k) => ({ ...k, pubkey: k.pubkey.toBase58() })),
  data: ix.data.toString("base64"),
});

/** SOL and the made-up tokens as Jupiter describes tokens. */
async function describe(mints: string[]) {
  const all = await Promise.all(
    [SOL, ...tokens].map(async (t) => ({
      id: t.mint.toBase58(),
      symbol: t.symbol,
      name: t.name,
      decimals: t.decimals,
      usdPrice: SOL_USD * (t === SOL ? 1 : await priceOf(t)),
      stats24h: { priceChange: 0, buyVolume: 0, sellVolume: 0 },
    })),
  );
  return all.filter((t) => mints.includes(t.id));
}
/** SOL per whole token. */
async function priceOf(token: Token) {
  const reserves = reservesOf((await client.pool(token.mint))!);
  return (Number(reserves.sol) / Number(reserves.token)) * 10 ** (token.decimals - 9);
}

/** Jupiter's widget needs real tokens, so there is only a box in its place. */
const WIDGET = `window.Jupiter = {
  init({ integratedTargetId, formProps }) {
    const box = document.getElementById(integratedTargetId);
    box.style.overflowWrap = "anywhere";
    box.textContent = "Stand-in for Jupiter's swap form " + JSON.stringify(formProps);
  },
  syncProps() {},
  close() {},
};`;

async function gecko(path: string, query: URLSearchParams) {
  const api = async (p: string) => (await fetch(API_URL + p)).json();
  const mint = /^\/networks\/solana\/tokens\/(\w+)\/pools$/.exec(path)?.[1];
  if (mint) {
    const token = tokens.find((t) => t.mint.toBase58() === mint);
    if (!token) return { data: [] };
    const pool = (await client.pool(token.mint))!;
    return {
      data: [
        {
          attributes: {
            address: pool.address.toBase58(),
            reserve_in_usd: "1000",
          },
          relationships: {
            base_token: { data: { id: `solana_${mint}` } },
            quote_token: { data: { id: `solana_${SOL.mint.toBase58()}` } },
          },
        },
      ],
    };
  }
  const chart = /^\/networks\/solana\/pools\/(\w+)\/ohlcv\/(minute|hour|day)$/.exec(path);
  if (!chart) return null;
  const pool = (await client.pools()).find((p) => p.address.toBase58() === chart[1])!;
  const token = tokens.find((t) => t.mint.equals(pool.state.tokenMint))!;
  const scale = 10 ** (token.decimals - 9);
  const unit = { minute: 60, hour: 3_600, day: 86_400 }[chart[2] as "minute"];
  const interval = unit * Number(query.get("aggregate"));
  const candles: Candle[] = await api(`/candles?pool=${chart[1]}&interval=${interval}`);
  return {
    data: {
      attributes: {
        ohlcv_list: candles
          .reverse()
          .map((c) => [
            c.time,
            c.open * scale,
            c.high * scale,
            c.low * scale,
            c.close * scale,
            (c.volume / 1e9) * SOL_USD,
          ]),
      },
    },
  };
}

async function answer({ pathname, searchParams }: URL) {
  switch (pathname) {
    case "/swap/v2/build":
      return build(searchParams);
    case "/tokens/v2/search":
      return describe((searchParams.get("query") ?? "").split(","));
    case "/price/v3": {
      const list = await describe((searchParams.get("ids") ?? "").split(","));
      return Object.fromEntries(list.map((t) => [t.id, t]));
    }
    default:
      return gecko(pathname.replace(/^\/api\/v2/, ""), searchParams);
  }
}

createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  if (url.pathname === "/plugin-v1.js") {
    response.writeHead(200, { "content-type": "text/javascript" }).end(WIDGET);
    return;
  }
  let [status, body]: [number, unknown] = [200, null];
  try {
    body = await answer(url);
    if (!body) [status, body] = [400, { error: "no route" }];
  } catch (error) {
    console.error(error);
    [status, body] = [500, { error: String(error) }];
  }
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}).listen(PORT, () => console.log(`Mock of Jupiter and GeckoTerminal: http://127.0.0.1:${PORT}`));

if (process.argv.includes("--quiet")) console.log("Not trading (--quiet)");
else await tradeAtRandom(connection, client, admin, markets);
