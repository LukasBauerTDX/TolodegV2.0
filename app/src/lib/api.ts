// Types and client of the server (services/api.ts), which also delivers this page.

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
  /** Pool, or the token's mint if the liquidity came from Jupiter. */
  pool: string;
  kind: "swap" | "limitOrder" | "widget";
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

/** A sale compared with what the tokens had cost. Amounts are lamports. */
export interface TradeResult {
  key: string;
  pool: string;
  cost: number;
  proceeds: number;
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
/** How this site is set up. */
export interface SiteInfo {
  network: "mainnet" | "testnet" | "devnet" | "localnet";
  tokens: ListedToken[];
  /** Null where Jupiter does not work, that is anywhere but on mainnet. */
  widget: {
    script: string;
    /** Collects the fee of the widget. Without it swaps carry no fee of this site. */
    referralAccount: string | null;
    feeBps: number;
  } | null;
  /** Address of Jupiter's leverage API, or null where it does not work. */
  perps: string | null;
}
/** Fees a trader paid through the widget, in lamports. */
export interface PaidFees {
  total: string;
}

/** Market data of tokens traded through Jupiter. */
export interface ExternalStats {
  /** Lamports per token base unit. */
  price: number;
  /** Over 24 hours, 0.01 = 1%. */
  change: number | null;
  volumeUsd: number | null;
  liquidityUsd: number | null;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, init);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
  return data as T;
}
const get = <T>(path: string, params: Record<string, string> = {}) =>
  request<T>(`${path}?${new URLSearchParams(params)}`);

export const fetchInfo = () => get<SiteInfo>("/info");
export const fetchPaidFees = (trader: string) => get<PaidFees>("/refunds", { trader });
/** A transaction (base64) that is signed by the operator and pays the open refund. */
export const requestRefund = (trader: string) =>
  request<{ transaction: string }>("/refunds/claim", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ trader }),
  });
export const fetchCandles = (pool: string, interval: Interval) =>
  get<Candle[]>("/candles", { pool, interval: String(INTERVALS[interval]) });
/** Latest trades of a market or of a trader, newest first. */
export const fetchTrades = (by: { pool: string } | { trader: string }) =>
  get<TradeRow[]>("/trades", by);
export const fetchStats = () => get<Record<string, MarketStats>>("/stats");
export const fetchResults = (owner: string) => get<TradeResult[]>("/results", { owner });

export const fetchExternalStats = () => get<Record<string, ExternalStats>>("/external/stats");
/** In USD, prices are those of a whole token. */
export const fetchExternalCandles = (mint: string, interval: Interval, currency: "SOL" | "USD") =>
  get<Candle[]>("/external/candles", { mint, currency, interval: String(INTERVALS[interval]) });
