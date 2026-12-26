// The server of MoonSwap: delivers the web app, market data (/api) and access to Solana (/rpc).
//   RPC_URL=... PORT=8787 DB=moonswap.db WALLET=operator.json npm run api
import { PublicKey } from "@solana/web3.js";
import { createServer, type IncomingMessage } from "node:http";
import type { PaidFees, SiteInfo } from "../app/src/lib/api.ts";
import { MoonSwapClient, SOL } from "../app/src/lib/moonswap.ts";
import { loadWallet } from "../scripts/common.ts";
import { networkOf } from "../scripts/deployment.ts";
import { connection } from "./db.ts";
import * as external from "./external.ts";
import { HttpError, limit } from "./http.ts";
import { isEnabledOn } from "./jupiter.ts";
import * as market from "./market.ts";
import { WIDGET_FEE_BPS, feeAccount, findReferral } from "./referral.ts";
import { claimRefund } from "./refunds.ts";
import { rpc } from "./rpc.ts";
import { sendFile } from "./static.ts";

const PORT = Number(process.env.PORT ?? 8787);
/** Set to 1 behind a reverse proxy, so that rate limits see the real client address. */
const TRUST_PROXY = process.env.TRUST_PROXY === "1";
const WIDGET_URL = process.env.WIDGET_URL ?? "https://plugin.jup.ag/plugin-v1.js";
const PERPS_URL = process.env.PERPS_URL ?? "https://perps-api.jup.ag/v2";
const WEEK = 604_800;
/** Enough for a transaction in an RPC request. */
const MAX_BODY_BYTES = 16_384;
/** Per visitor and minute. */
const RPC_PER_MINUTE = 600;
const CLAIMS_PER_MINUTE = 10;

const genesis = await connection.getGenesisHash();
const network = networkOf(genesis);
const isEnabled = isEnabledOn(genesis);
const referral = isEnabled ? await findReferral(connection, loadWallet().publicKey) : null;
const referralAccount = referral?.address.toBase58() ?? null;
const info: SiteInfo = {
  network,
  tokens: isEnabled ? external.tokens() : [],
  widget: isEnabled ? { script: WIDGET_URL, referralAccount, feeBps: WIDGET_FEE_BPS } : null,
  perps: (network === "mainnet" && PERPS_URL) || null,
};

function visitor(request: IncomingMessage) {
  const forwarded = String(request.headers["x-forwarded-for"] ?? "").split(",").at(-1)?.trim();
  return (TRUST_PROXY && forwarded) || String(request.socket.remoteAddress);
}

async function readJson(request: IncomingMessage): Promise<any> {
  // Browsers ask before other sites may send this type, and this server never agrees.
  if (!request.headers["content-type"]?.startsWith("application/json"))
    throw new HttpError(415, "Only JSON is accepted.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "The request is too long.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new HttpError(400, "Invalid JSON.");
  }
}

async function handle(request: IncomingMessage, url: URL): Promise<unknown> {
  const query = (name: string) => url.searchParams.get(name) ?? "";
  const interval = () => {
    const seconds = Number(query("interval"));
    if (!Number.isInteger(seconds) || seconds < 15 || seconds > WEEK)
      throw new HttpError(400, "Invalid interval.");
    return seconds;
  };
  switch (`${request.method} ${url.pathname}`) {
    case "POST /rpc":
      limit(`rpc ${visitor(request)}`, RPC_PER_MINUTE, 60);
      return rpc(await readJson(request), network === "localnet");

    case "GET /api/info":
      return info;
    case "GET /api/candles":
      return market.candles(query("pool"), interval());
    case "GET /api/trades":
      return query("trader")
        ? market.trades("trader", query("trader"))
        : market.trades("pool", query("pool"));
    case "GET /api/stats":
      return market.stats();
    case "GET /api/results":
      return market.results(query("owner")).slice(0, 50);
    case "GET /api/external/stats":
      return isEnabled ? external.stats() : {};
    case "GET /api/external/candles":
      return external.candles(query("mint"), interval(), url.searchParams.get("currency") === "USD");

    case "GET /api/refunds":
      return { total: String(market.paidFees(query("trader"))) } satisfies PaidFees;
    case "POST /api/refunds/claim":
      limit(`claim ${visitor(request)}`, CLAIMS_PER_MINUTE, 60);
      return claimRefund((await readJson(request))?.trader);
  }
  throw new HttpError(404, "Not found.");
}

/** The accounts that fees of the widget arrive in. */
async function feeAccounts(): Promise<PublicKey[]> {
  if (!referral) return [];
  const mints = info.tokens.map((t) => new PublicKey(t.mint));
  const tokens = [SOL, ...(await new MoonSwapClient(connection).tokens(mints))];
  const accounts = tokens.map((t) => feeAccount(referral.address, t));
  const exists = await connection.getMultipleAccountsInfo(accounts);
  return accounts.filter((_, i) => exists[i]);
}

const indexed = await feeAccounts();
createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  if (request.method === "GET" && sendFile(url.pathname, response)) return;
  const headers = {
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
    "content-type": "application/json",
  };
  try {
    const body = JSON.stringify(await handle(request, url));
    response.writeHead(200, headers).end(body);
  } catch (error) {
    const known = error instanceof HttpError;
    if (!known) console.error(error);
    response
      .writeHead(known ? error.status : 500, headers)
      .end(JSON.stringify({ error: known ? error.message : "Something went wrong." }));
  }
}).listen(PORT, () => console.log(`MoonSwap on ${network}: http://localhost:${PORT}`));
if (isEnabled && indexed.length === 0)
  console.warn("Swaps in Jupiter's widget carry no fee yet: run npm run referral");

await market.keepIndexing(indexed);
