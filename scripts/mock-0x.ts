// Local network only: stands in for 0x and GeckoTerminal, which know nothing but mainnet.
// It lists two made-up tokens in pools the app does not vouch for and routes through them,
// answering in the format of the real services. Stop with Ctrl-C.
//   npm run mock-0x
//   ZEROEX_URL=http://127.0.0.1:8788 GECKO_URL=http://127.0.0.1:8788/api/v2 \
//     TOKEN_LIST=deployments/mock-tokens.json npm run api     (keeper: ZEROEX_URL)
import { ComputeBudgetProgram, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Candle } from "../app/src/lib/api.ts";
import { quoteExactIn, withSlippage } from "../app/src/lib/math.ts";
import { MoonSwapClient, SOL, feeBps, quoteTwoHop, reservesOf } from "../app/src/lib/moonswap.ts";
import { connect, createLookupTable, loadWallet, requireLocalnet } from "./common.ts";
import { ensureListed, tradeAtRandom } from "./market.ts";

requireLocalnet();
const PORT = Number(process.env.PORT ?? 8788);
/** The API that indexes the pools; charts are made from it. */
const API_URL = process.env.API_URL ?? "http://127.0.0.1:8787";
const NATIVE = "So11111111111111111111111111111111111111111";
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
  false,
);
const tokens = markets.map((m) => m.token);
mkdirSync("deployments", { recursive: true });
writeFileSync(
  "deployments/mock-tokens.json",
  JSON.stringify(tokens.map((t) => ({ mint: t.mint.toBase58(), symbol: t.symbol, name: t.name }))),
);

async function route(request: Record<string, any>) {
  const find = (mint: string) =>
    mint === NATIVE ? SOL : tokens.find((t) => t.mint.toBase58() === mint);
  const [from, to] = [find(request.token_in), find(request.token_out)];
  if (!from || !to || from === to) return null;
  const user = new PublicKey(request.taker);
  const [amount, slippage] = [BigInt(request.amount_in), BigInt(request.slippage_bps ?? 50)];
  const pool = async (t: typeof SOL) => (await client.pool(t.mint))!;
  let output: bigint;
  let ixs: TransactionInstruction[];
  if (from !== SOL && to !== SOL) {
    const hop = quoteTwoHop(await pool(from), await pool(to), amount, feeBps(config));
    if (!hop) return null;
    output = hop.second.token;
    const minimum = withSlippage(output, slippage);
    ixs = await client.swapTwoHop(user, from, to, amount, minimum, config, msw!);
  } else {
    const [token, isBuy] = from === SOL ? [to, true] : [from, false];
    const quote = quoteExactIn(isBuy, amount, reservesOf(await pool(token)), feeBps(config));
    if (!quote) return null;
    output = isBuy ? quote.token : quote.sol;
    ixs = await client.swap(user, token, isBuy, quote, slippage, config, msw!);
  }
  return { output, minimum: withSlippage(output, slippage), ixs };
}

// Like real routes, those of the mock need a lookup table.
const sample = await Promise.all(
  tokens.map((t) =>
    route({ token_in: NATIVE, token_out: t.mint.toBase58(), amount_in: 1e9, taker: NATIVE }),
  ),
);
const accounts = sample.flatMap((r) => r!.ixs.flatMap((ix) => ix.keys.map((k) => k.pubkey)));
const table = await createLookupTable(connection, admin, [
  ...new Map(accounts.map((a) => [a.toBase58(), a])).values(),
]);

const bytes = (key: PublicKey) => [...key.toBytes()];
async function swapInstructions(body: string) {
  const request = JSON.parse(body);
  const fail = (error: string) => ({ status: 400, body: { code: "MOCK", error } });
  if (request.transaction_version !== "v0" || !(request.reserve_transaction_bytes > 0))
    return fail("not usable with web3.js 1.x");
  const found = await route(request);
  if (!found) return fail("no route");
  return {
    status: 200,
    body: {
      amount_out: Number(found.output),
      min_amount_out: Number(found.minimum),
      // 0x leaves the compute budget to the caller.
      instructions: found.ixs
        .filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId))
        .map((ix) => ({
          program_id: bytes(ix.programId),
          accounts: ix.keys.map((k) => ({
            pubkey: bytes(k.pubkey),
            is_signer: k.isSigner,
            is_writable: k.isWritable,
          })),
          data: [...ix.data],
        })),
      address_lookup_tables: [table.toBase58()],
      zid: "mock",
    },
  };
}

async function gecko(path: string, query: URLSearchParams) {
  const api = async (p: string) => (await fetch(API_URL + p)).json();
  const mint = /^\/networks\/solana\/tokens\/(\w+)\/pools$/.exec(path)?.[1];
  if (mint) {
    const token = tokens.find((t) => t.mint.toBase58() === mint);
    if (!token) return { data: [] };
    const pool = (await client.pool(token.mint))!;
    const reserves = reservesOf(pool);
    const price = (Number(reserves.sol) / Number(reserves.token)) * 10 ** (token.decimals - 9);
    const day = (await api("/stats"))[pool.address.toBase58()];
    const open = day ? day.open * 10 ** (token.decimals - 9) : price;
    return {
      data: [
        {
          attributes: {
            address: pool.address.toBase58(),
            base_token_price_quote_token: String(price),
            price_change_percentage: { h24: String(((price / open - 1) * 100).toFixed(3)) },
            volume_usd: { h24: String(((day?.volume ?? 0) / 1e9) * SOL_USD) },
            reserve_in_usd: String((Number(reserves.sol) / 1e9) * 2 * SOL_USD),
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

createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  let answer: { status: number; body: unknown };
  try {
    if (request.method === "POST" && url.pathname === "/solana/swap-instructions") {
      let body = "";
      for await (const chunk of request) body += chunk;
      answer = await swapInstructions(body);
    } else {
      const body = await gecko(url.pathname.replace(/^\/api\/v2/, ""), url.searchParams);
      answer = { status: body ? 200 : 404, body };
    }
  } catch (error) {
    console.error(error);
    answer = { status: 500, body: { error: String(error) } };
  }
  response
    .writeHead(answer.status, { "content-type": "application/json" })
    .end(JSON.stringify(answer.body));
}).listen(PORT, () => console.log(`Mock of 0x and GeckoTerminal: http://127.0.0.1:${PORT}`));

if (process.argv.includes("--quiet")) console.log("Not trading (--quiet)");
else await tradeAtRandom(connection, client, admin, markets);
