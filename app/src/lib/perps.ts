// Leverage through Jupiter Perps. The browser talks to Jupiter directly; no key is needed.
// Jupiter calls this API a work in progress: https://developers.jup.ag/docs/perps
import { PublicKey } from "@solana/web3.js";
import { SOL, type Token } from "./moonswap.ts";

export type Asset = "SOL" | "BTC" | "ETH";
export type Collateral = "SOL" | "USDC";
export type Side = "long" | "short";

const token = (symbol: string, name: string, mint: string, decimals: number): Token => ({
  mint: new PublicKey(mint),
  program: SOL.program,
  decimals,
  symbol,
  name,
});
export const ASSETS: Record<Asset, Token> = {
  SOL,
  BTC: token("BTC", "Bitcoin", "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", 8),
  ETH: token("ETH", "Ether", "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", 8),
};
export const COLLATERAL: Record<Collateral, Token> = {
  SOL,
  USDC: token("USDC", "USD Coin", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", 6),
};
export const [MIN_LEVERAGE, MAX_LEVERAGE] = [2, 20];
/** How much worse than the quote a trade may execute. */
const SLIPPAGE_BPS = "100";

/** Amounts named `…Usd` in quotes and positions are millionths of a dollar. */
export const dollars = (amount: string) => Number(amount) / 1e6;
export const toMicro = (amount: number) => String(Math.round(amount * 1e6));

export interface PerpStats {
  /** In dollars, unlike in quotes. */
  price: string;
  /** Percent. */
  priceChange24H: string;
  priceHigh24H: string;
  priceLow24H: string;
  volume: string;
}
export interface PerpPool {
  /** Percent per hour. */
  longBorrowRatePercent: string;
  shortBorrowRatePercent: string;
}
export interface Quote {
  averagePriceUsd: string;
  leverage: string;
  liquidationPriceUsd: string;
  openFeeUsd: string;
  positionCollateralUsd: string;
  positionSizeUsd: string;
  priceImpactFeeUsd: string;
}
export interface Position {
  asset: Asset;
  positionPubkey: string;
  side: Side;
  leverage: string;
  sizeUsd: string;
  collateralUsd: string;
  entryPriceUsd: string;
  markPriceUsd: string;
  liquidationPriceUsd: string;
  pnlAfterFeesUsd: string;
  pnlAfterFeesPct: string;
  tpslRequests: { requestType: "tp" | "sl"; triggerPriceUsd: string | null }[];
}
export interface PerpTrade {
  action: "Increase" | "Decrease";
  orderType: "Market" | "Trigger" | "Liquidation";
  /** "SOL-PERP" */
  positionName: string;
  side: Side;
  /** This and the following amounts are dollars. */
  size: string;
  price: string;
  fee: string;
  pnl: string | null;
  txHash: string;
  createdTime: number;
}
interface Built {
  /** Null without a wallet. */
  serializedTxBase64: string | null;
  txMetadata: { lastValidBlockHeight: string } | null;
}

export interface Order {
  asset: Asset;
  side: Side;
  input: Collateral;
  /** In the smallest unit of the input. */
  amount: bigint;
  leverage: number;
  /** Trigger prices in dollars. */
  takeProfit?: number;
  stopLoss?: number;
}

export type PerpsClient = ReturnType<typeof perpsClient>;
export function perpsClient(url: string) {
  async function request<T>(path: string, body?: unknown): Promise<T> {
    const response = await fetch(
      url + path,
      body
        ? {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }
        : undefined,
    );
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message ?? `Jupiter answered ${response.status}.`);
    return data as T;
  }
  const list = async <T>(path: string) => (await request<{ dataList: T[] }>(path)).dataList;
  /** Without a wallet this only returns the quote. */
  const increase = (order: Order, wallet?: string) => {
    // Profits are paid in what backs the position: the asset for longs, dollars for shorts.
    const receiveToken = order.side === "long" ? order.asset : "USDC";
    const triggers = [
      { requestType: "tp", price: order.takeProfit },
      { requestType: "sl", price: order.stopLoss },
    ].filter((t) => t.price);
    return request<Built & { quote: Quote }>("/positions/increase", {
      asset: order.asset,
      side: order.side,
      inputToken: order.input,
      inputTokenAmount: String(order.amount),
      leverage: String(order.leverage),
      maxSlippageBps: SLIPPAGE_BPS,
      walletAddress: wallet,
      tpsl: triggers.map(({ requestType, price }) => ({
        requestType,
        receiveToken,
        triggerPrice: toMicro(price!),
      })),
    });
  };
  return {
    stats: (asset: Asset) => request<PerpStats>(`/market-stats?mint=${ASSETS[asset].mint}`),
    pool: (asset: Asset) => request<PerpPool>(`/pool-info?mint=${ASSETS[asset].mint}`),
    positions: (wallet: string) => list<Position>(`/positions?walletAddress=${wallet}`),
    trades: (wallet: string) => list<PerpTrade>(`/trades?walletAddress=${wallet}&start=0&end=30`),
    quote: async (order: Order) => (await increase(order)).quote,
    open: (order: Order, wallet: string): Promise<Built> => increase(order, wallet),
    close: (position: Position) =>
      request<Built>("/positions/decrease", {
        positionPubkey: position.positionPubkey,
        receiveToken: position.side === "long" ? position.asset : "USDC",
        entirePosition: true,
        maxSlippageBps: SLIPPAGE_BPS,
      }),
    /** Jupiter adds its own signature and sends the transaction. */
    execute: (action: "increase-position" | "decrease-position", signed: Uint8Array) =>
      request<{ txid: string }>("/transaction/execute", {
        action,
        serializedTxBase64: btoa(String.fromCharCode(...signed)),
      }),
  };
}
