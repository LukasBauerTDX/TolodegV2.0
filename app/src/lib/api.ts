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
  pool: string;
  kind: "swap" | "limitOrder" | "openPosition" | "closePosition" | "liquidation";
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

export const BASE: string | undefined = import.meta.env?.VITE_API_URL;
export const hasHistory = Boolean(BASE);

async function get<T>(path: string, params: Record<string, string>): Promise<T> {
  if (!BASE) throw new Error("VITE_API_URL is not set");
  const response = await fetch(`${BASE}${path}?${new URLSearchParams(params)}`);
  if (!response.ok) throw new Error(`API: ${response.status}`);
  return response.json() as Promise<T>;
}

export const fetchCandles = (pool: string, interval: Interval) =>
  get<Candle[]>("/candles", { pool, interval: String(INTERVALS[interval]) });
/** Latest trades of a market or of a trader, newest first. */
export const fetchTrades = (by: { pool: string } | { trader: string }) =>
  get<TradeRow[]>("/trades", by);
export const fetchStats = () => get<Record<string, MarketStats>>("/stats", {});
