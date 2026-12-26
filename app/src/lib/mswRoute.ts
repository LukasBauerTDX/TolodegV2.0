import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { quoteExactIn, spotPrice, withSlippage } from "./math.ts";
import { NETWORK_FEE_LAMPORTS, estimateRefund, feeBps, reservesOf } from "./moonswap.ts";
import type { Exchange } from "./useMoonSwap.ts";

/** What a market order in the MSW pool would do right now. */
export interface Route {
  /** What arrives, trading fee deducted. */
  output: bigint;
  minimum: bigint;
  /** Lamports. */
  fee: bigint;
  feeBps: bigint;
  refund: bigint;
  impact: number;
  networkFee: bigint;
  build: (user: PublicKey) => Promise<TransactionInstruction[]>;
}

/** MSW against SOL trades in MoonSwap's own pool, the only place that has it. */
export function mswRoute(
  exchange: Exchange,
  isBuy: boolean,
  amount: bigint | null,
  slippageBps: bigint,
): Route | null {
  const { client, config, msw, mswPool: pool } = exchange;
  const bps = feeBps(config);
  const quote = pool && amount && quoteExactIn(isBuy, amount, reservesOf(pool), bps);
  if (!quote) return null;
  const output = isBuy ? quote.token : quote.sol;
  // Compared with a tiny trade at the current price.
  const price = Number(spotPrice(reservesOf(pool))) / 2 ** 64;
  const ideal = Number(amount) * (1 - Number(bps) / 10_000) * (isBuy ? 1 / price : price);
  return {
    output,
    minimum: withSlippage(output, slippageBps),
    fee: quote.fee,
    feeBps: bps,
    refund: estimateRefund(quote.fee, exchange),
    impact: 1 - Number(output) / ideal,
    networkFee: NETWORK_FEE_LAMPORTS,
    build: (user) => client.swap(user, msw, isBuy, quote, slippageBps, config, msw),
  };
}
