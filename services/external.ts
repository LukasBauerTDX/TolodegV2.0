// Prices and charts of tokens that are traded through Jupiter. They have no pool here. Prices
// come from Jupiter, candles from GeckoTerminal, because Jupiter has no public API for them.
// Trading works without either.
//   GECKO_URL    another address, such as the local mock
//   TOKEN_LIST   JSON file with the offered tokens, default services/tokens.json
import { readFileSync } from "node:fs";
import type { Candle, ExternalStats, ListedToken } from "../app/src/lib/api.ts";
import { HttpError } from "./http.ts";
import { tokenInfo } from "./jupiter.ts";

const URL = process.env.GECKO_URL ?? "https://api.geckoterminal.com/api/v2";
const LIST = process.env.TOKEN_LIST ?? new globalThis.URL("tokens.json", import.meta.url);
const SOL = "So11111111111111111111111111111111111111112";
const SOL_ID = `solana_${SOL}`;
/** The free API allows about 30 calls a minute. */
const POOL_MS = 600_000;
const CANDLES_MS = 30_000;
const PAUSE_MS = 2_200;
/** Before asking again after "too many requests". */
const BUSY_MS = 6_000;
const FRAMES: Record<string, string> = {
  60: "minute?aggregate=1",
  300: "minute?aggregate=5",
  900: "minute?aggregate=15",
  3600: "hour?aggregate=1",
  14400: "hour?aggregate=4",
  86400: "day?aggregate=1",
};

export const tokens = (): ListedToken[] => JSON.parse(readFileSync(LIST, "utf8"));

/** Calls one after the other, with a pause, and shares answers between all visitors. */
const cache = new Map<string, { until: number; value: Promise<any> }>();
let queue: Promise<unknown> = Promise.resolve();
function get(path: string, keepMs: number): Promise<any> {
  const known = cache.get(path);
  if (known && known.until > Date.now()) return known.value;
  const fresh = queue.then(async () => {
    const ask = () => fetch(URL + path, { signal: AbortSignal.timeout(8_000) });
    let response = await ask();
    if (response.status === 429) {
      await new Promise((r) => setTimeout(r, BUSY_MS));
      response = await ask();
    }
    if (!response.ok) throw new Error(`GeckoTerminal answered ${response.status}`);
    return response.json();
  });
  // An old answer is better than none.
  const value = known ? fresh.catch(() => known.value) : fresh;
  const pause = process.env.GECKO_URL ? 0 : PAUSE_MS;
  queue = fresh.catch(() => {}).then(() => new Promise((r) => setTimeout(r, pause)));
  const entry = { until: Date.now() + keepMs, value };
  cache.set(path, entry);
  // Do not hold on to a failure for as long as to an answer.
  fresh.catch(() => (entry.until = Math.min(entry.until, Date.now() + 10_000)));
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
  return value;
}

/** One question for all tokens, so that visitors share the answer. */
const info = () => tokenInfo([SOL, ...tokens().map((t) => t.mint)]);

/** The most liquid pool of a token; unless in USD, one that is priced in SOL. */
async function poolOf(mint: string, inUsd: boolean) {
  const { data } = await get(`/networks/solana/tokens/${mint}/pools?page=1`, POOL_MS);
  const pools = (data as any[]).filter(
    ({ relationships: r }) =>
      r.base_token.data.id === `solana_${mint}` && (inUsd || r.quote_token.data.id === SOL_ID),
  );
  const liquidity = (p: any) => Number(p.attributes.reserve_in_usd) || 0;
  const best = pools.sort((a, b) => liquidity(b) - liquidity(a))[0];
  if (!best) throw new Error(`no pool of ${mint}`);
  return best.attributes;
}

const latest: Record<string, ExternalStats> = {};
let refreshing: Promise<void> | undefined;
async function refresh() {
  try {
    const { [SOL]: sol, ...others } = await info();
    for (const [mint, token] of Object.entries(others)) {
      if (!token.usdPrice) continue;
      const [day, solDay] = [token.stats24h ?? {}, sol.stats24h ?? {}];
      latest[mint] = {
        price: (token.usdPrice / sol.usdPrice) * 10 ** (9 - token.decimals),
        // Jupiter tells changes in USD, but the markets here are priced in SOL.
        change:
          day.priceChange === undefined
            ? null
            : (100 + day.priceChange) / (100 + (solDay.priceChange ?? 0)) - 1,
        volumeUsd: (day.buyVolume ?? 0) + (day.sellVolume ?? 0) || null,
        liquidityUsd: token.liquidity ?? null,
      };
    }
  } catch (error) {
    console.warn(`Market data: ${String(error)}`);
  }
}
/** Answers with what is known, while a refresh runs in the background if it is due. */
export async function stats() {
  refreshing ??= refresh().finally(() => (refreshing = undefined));
  if (Object.keys(latest).length === 0) await refreshing;
  return latest;
}

/** Tokens that can be traded with leverage. */
const PERPS = new Set([
  SOL,
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", // BTC
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", // ETH
]);

/** Prices are lamports per token base unit, or USD per token. */
export async function candles(mint: string, interval: number, inUsd: boolean): Promise<Candle[]> {
  const frame = FRAMES[interval];
  if (!frame) throw new HttpError(400, "Invalid interval.");
  if (!(inUsd ? PERPS.has(mint) : tokens().some((t) => t.mint === mint))) throw new HttpError(404, "Unknown token.");
  try {
    const [{ address }, known] = await Promise.all([poolOf(mint, inUsd), inUsd ? undefined : info()]);
    const { data } = await get(
      `/networks/solana/pools/${address}/ohlcv/${frame}&limit=1000&currency=${inUsd ? "usd" : "token"}&token=base`,
      CANDLES_MS,
    );
    const scale = known ? 10 ** (9 - known[mint].decimals) : 1;
    return (data.attributes.ohlcv_list as number[][])
      .map(([time, open, high, low, close, volume]) => ({
        time: time!,
        open: open! * scale,
        high: high! * scale,
        low: low! * scale,
        close: close! * scale,
        volume: volume!,
      }))
      .sort((a, b) => a.time - b.time);
  } catch (error) {
    console.warn(`Candles of ${mint}: ${String(error)}`);
    throw new HttpError(502, "GeckoTerminal has no data right now.");
  }
}
