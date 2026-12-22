// Market data for the app and its gateway to 0x.
//   RPC_URL=... PORT=8787 DB=moonswap.db ZEROEX_API_KEY=... npm run api
import { createServer, type IncomingMessage } from "node:http";
import type { ZeroExInfo } from "../app/src/lib/api.ts";
import { deployment } from "../scripts/deployment.ts";
import { RPC_URL, connection } from "./db.ts";
import * as external from "./external.ts";
import { HttpError, limit } from "./http.ts";
import * as market from "./market.ts";
import * as zeroex from "./zeroex.ts";

const PORT = Number(process.env.PORT ?? 8787);
/** Set to 1 behind a reverse proxy, so that rate limits see the real client address. */
const TRUST_PROXY = process.env.TRUST_PROXY === "1";
/** Address of the app, comma separated. Without it every website may use the 0x gateway. */
const ORIGINS = process.env.APP_ORIGIN?.split(",");
const WEEK = 604_800;
/** Quotes per visitor and minute; each one counts against the operator's 0x plan. */
const QUOTES_PER_MINUTE = 60;

const genesis = await connection.getGenesisHash();

async function handle(request: IncomingMessage): Promise<unknown> {
  if (request.method !== "GET") throw new HttpError(405, "Only GET is supported.");
  const url = new URL(request.url ?? "/", "http://localhost");
  const query = (name: string) => url.searchParams.get(name) ?? "";
  const interval = () => {
    const seconds = Number(query("interval"));
    if (!Number.isInteger(seconds) || seconds < 15 || seconds > WEEK)
      throw new HttpError(400, "Invalid interval.");
    return seconds;
  };
  switch (url.pathname) {
    case "/candles":
      return market.candles(query("pool"), interval());
    case "/trades":
      return query("trader")
        ? market.trades("trader", query("trader"))
        : market.trades("pool", query("pool"));
    case "/stats":
      return market.stats();
    case "/results":
      return market.results(query("owner")).slice(0, 50);

    case "/external/stats":
      return zeroex.isEnabled ? external.stats() : {};
    case "/external/candles":
      return external.candles(query("mint"), interval());

    case "/0x/info":
      return {
        enabled: zeroex.isEnabled,
        tokens: zeroex.isEnabled ? external.tokens() : [],
        lookupTable: process.env.LOOKUP_TABLE ?? deployment(genesis).lookupTable ?? null,
      } satisfies ZeroExInfo;
    case "/0x/quote": {
      const forwarded = String(request.headers["x-forwarded-for"] ?? "").split(",").at(-1)?.trim();
      const ip = (TRUST_PROXY && forwarded) || String(request.socket.remoteAddress);
      if (ORIGINS && !ORIGINS.includes(request.headers.origin ?? ""))
        throw new HttpError(403, "Unknown site (APP_ORIGIN).");
      limit(`quote ${ip}`, QUOTES_PER_MINUTE, 60);
      return zeroex.quote({
        sell: query("sell"),
        buy: query("buy"),
        amount: query("amount"),
        taker: query("taker"),
        slippage: query("slippage"),
        use: "swap",
      });
    }
  }
  throw new HttpError(404, "Not found.");
}

createServer(async (request, response) => {
  // Open to every site: nothing here depends on cookies or accounts.
  const headers = {
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
    "content-type": "application/json",
  };
  try {
    const body = JSON.stringify(await handle(request));
    response.writeHead(200, headers).end(body);
  } catch (error) {
    const known = error instanceof HttpError;
    if (!known) console.error(error);
    response
      .writeHead(known ? error.status : 500, headers)
      .end(JSON.stringify({ error: known ? error.message : "Something went wrong." }));
  }
}).listen(PORT, () =>
  console.log(
    `API: http://localhost:${PORT} (RPC ${RPC_URL}, 0x ${zeroex.isEnabled ? "on" : "off: set ZEROEX_API_KEY"})`,
  ),
);

await market.keepIndexing();
