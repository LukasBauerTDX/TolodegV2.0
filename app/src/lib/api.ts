// Types and client of the market data served by services/api.ts.

/** Prices are lamports per token base unit; multiply by 10^(decimals - 9) for SOL per token. */
export interface Candle {
  /** Unix seconds, start of the interval. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Lamports. */
  volume: number;
}

export interface TradeRow {
  id: number;
  signature: string;
  /** Pool, or the token's mint if the liquidity came from 0x. */
  pool: string;
  kind: "swap" | "limitOrder" | "external" | "openPosition" | "closePosition" | "liquidation";
  isBuy: boolean;
  trader: string;
  sol: string;
  tokens: string;
  price: number;
  time: number;
}

export interface MarketStats {
  /** Price 24 hours ago, or the first known one. */
  open: number;
  high: number;
  low: number;
  volume: number;
}

export const INTERVALS = { "15s": 15, "1m": 60, "5m": 300, "15m": 900, "1h": 3_600, "4h": 14_400, "1D": 86_400 };
export type Interval = keyof typeof INTERVALS;

/** A finished trade, computed by the server from on-chain data. Amounts are lamports. */
export interface TradeResult {
  key: string;
  pool: string;
  kind: "spot" | "long" | "short";
  liquidated: boolean;
  cost: number;
  proceeds: number;
  leverage: number;
  /** Lamports per token base unit. */
  entryPrice: number;
  exitPrice: number;
  time: number;
}

export interface ListedToken {
  mint: string;
  symbol: string;
  name: string;
  /** False for tokens that only appear in the swap form, such as stablecoins. */
  spot?: boolean;
}
/** What the server offers through 0x. */
export interface ZeroExInfo {
  enabled: boolean;
  tokens: ListedToken[];
  /** Address lookup table that keeps transactions with a 0x route small enough. */
  lookupTable: string | null;
}
/** A route found by 0x, normalized by the server. Amounts are base units. */
export interface ZeroExQuote {
  amountOut: string;
  minAmountOut: string;
  instructions: {
    programId: string;
    accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
    /** base64 */
    data: string;
  }[];
  lookupTables: string[];
}
/** Market data of tokens traded through 0x, from GeckoTerminal. */
export interface ExternalStats {
  /** Lamports per token base unit. */
  price: number;
  /** Over 24 hours, 0.01 = 1%. */
  change: number | null;
  volumeUsd: number | null;
  liquidityUsd: number | null;
}

export const BASE: string | undefined = import.meta.env?.VITE_API_URL;
export const hasHistory = Boolean(BASE);

async function get<T>(path: string, params: Record<string, string>): Promise<T> {
  if (!BASE) throw new Error("VITE_API_URL is not set");
  const response = await fetch(`${BASE}${path}?${new URLSearchParams(params)}`);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `API: ${response.status}`);
  return data as T;
}

export const fetchCandles = (pool: string, interval: Interval) =>
  get<Candle[]>("/candles", { pool, interval: String(INTERVALS[interval]) });
/** Latest trades of a market or of a trader, newest first. */
export const fetchTrades = (by: { pool: string } | { trader: string }) =>
  get<TradeRow[]>("/trades", by);
export const fetchStats = () => get<Record<string, MarketStats>>("/stats", {});
export const fetchResults = (owner: string) => get<TradeResult[]>("/results", { owner });

export const fetchZeroExInfo = () => get<ZeroExInfo>("/0x/info", {});
export const fetchZeroExQuote = (params: {
  sell: string;
  buy: string;
  amount: string;
  taker: string;
  slippage: string;
}) => get<ZeroExQuote>("/0x/quote", params);
export const fetchExternalStats = () => get<Record<string, ExternalStats>>("/external/stats", {});
export const fetchExternalCandles = (mint: string, interval: Interval) =>
  get<Candle[]>("/external/candles", { mint, interval: String(INTERVALS[interval]) });
