// Prices and charts of tokens that are traded through 0x. They have no pool here, so the
// data comes from GeckoTerminal. Trading works without it.
//   GECKO_URL    another address, such as the local mock
//   TOKEN_LIST   JSON file with the offered tokens, default services/tokens.json
import { PublicKey } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import type { Candle, ExternalStats, ListedToken } from "../app/src/lib/api.ts";
import { connection } from "./db.ts";
import { HttpError } from "./http.ts";

const URL = process.env.GECKO_URL ?? "https://api.geckoterminal.com/api/v2";
const LIST = process.env.TOKEN_LIST ?? new globalThis.URL("tokens.json", import.meta.url);
const SOL_ID = "solana_So11111111111111111111111111111111111111112";
/** The free API allows about 30 calls a minute. */
const STATS_MS = 90_000;
const CANDLES_MS = 30_000;
const PAUSE_MS = 2_200;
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
  const value = queue.then(async () => {
    const response = await fetch(URL + path, { signal: AbortSignal.timeout(8_000) });
    if (!response.ok) throw new Error(`GeckoTerminal answered ${response.status}`);
    return response.json();
  });
  const pause = process.env.GECKO_URL ? 0 : PAUSE_MS;
  queue = value.catch(() => {}).then(() => new Promise((r) => setTimeout(r, pause)));
  const entry = { until: Date.now() + keepMs, value };
  cache.set(path, entry);
  // Do not hold on to a failure for as long as to an answer.
  value.catch(() => (entry.until = Math.min(entry.until, Date.now() + 10_000)));
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
  return value;
}

const decimals = new Map<string, number>();
async function decimalsOf(mint: string): Promise<number> {
  if (!decimals.has(mint)) {
    const info = await connection.getAccountInfo(new PublicKey(mint));
    if (!info) throw new Error(`${mint} does not exist on this cluster`);
    decimals.set(mint, info.data[44]!);
  }
  return decimals.get(mint)!;
}

/** The most liquid pool that is priced in SOL. */
async function poolOf(mint: string) {
  const { data } = await get(`/networks/solana/tokens/${mint}/pools?page=1`, STATS_MS);
  const pools = (data as any[]).filter(
    ({ relationships: r }) =>
      r.quote_token.data.id === SOL_ID && r.base_token.data.id === `solana_${mint}`,
  );
  const liquidity = (p: any) => Number(p.attributes.reserve_in_usd) || 0;
  const best = pools.sort((a, b) => liquidity(b) - liquidity(a))[0];
  if (!best) throw new Error(`no SOL pool of ${mint}`);
  return best.attributes;
}
const number = (value: unknown) => (Number.isFinite(Number(value ?? NaN)) ? Number(value) : null);

const latest: Record<string, ExternalStats> = {};
let refreshing: Promise<void> | undefined;
async function refresh() {
  await Promise.all(
    tokens()
      .filter((t) => t.spot !== false)
      .map(async ({ mint }) => {
        try {
          const [pool, digits] = await Promise.all([poolOf(mint), decimalsOf(mint)]);
          const price = number(pool.base_token_price_quote_token);
          if (!price) return;
          const change = number(pool.price_change_percentage?.h24);
          latest[mint] = {
            price: price * 10 ** (9 - digits),
            change: change === null ? null : change / 100,
            volumeUsd: number(pool.volume_usd?.h24),
            liquidityUsd: number(pool.reserve_in_usd),
          };
        } catch (error) {
          console.warn(`Market data: ${String(error)}`);
        }
      }),
  );
}
/** Answers at once with what is known; a refresh runs in the background if it is due. */
export function stats() {
  refreshing ??= refresh().finally(() => (refreshing = undefined));
  return latest;
}

export async function candles(mint: string, interval: number): Promise<Candle[]> {
  const frame = FRAMES[interval];
  if (!frame) throw new HttpError(400, "Invalid interval.");
  if (!tokens().some((t) => t.mint === mint)) throw new HttpError(404, "Unknown token.");
  try {
    const [{ address }, digits] = await Promise.all([poolOf(mint), decimalsOf(mint)]);
    const { data } = await get(
      `/networks/solana/pools/${address}/ohlcv/${frame}&limit=1000&currency=token&token=base`,
      CANDLES_MS,
    );
    const scale = 10 ** (9 - digits);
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
