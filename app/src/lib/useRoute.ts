import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { useEffect, useState } from "react";
import { fetchZeroExQuote, type ZeroExQuote } from "./api.ts";
import { quoteExactIn, spotPrice, withSlippage } from "./math.ts";
import {
  EXTERNAL_NETWORK_FEE_LAMPORTS,
  NETWORK_FEE_LAMPORTS,
  SOL,
  estimateRefund,
  feeBps,
  feeOf,
  quoteTwoHop,
  reservesOf,
  type Token,
} from "./moonswap.ts";
import type { Exchange, Versioned } from "./useMoonSwap.ts";
import { loadLookupTables, routeInstructions } from "./zeroex.ts";

/** The best way to exchange one token for another right now. */
export interface Route {
  source: "0x" | "pool";
  /** What arrives, trading fee deducted. */
  output: bigint;
  minimum: bigint;
  /** Lamports. */
  fee: bigint;
  /** Whether the fee is neither part of the input nor of the output. */
  feeOnTop: boolean;
  refund: bigint;
  /** Known for pools only. */
  impact: number | null;
  networkFee: bigint;
  build: (user: PublicKey) => Promise<TransactionInstruction[] | Versioned>;
}

const DEBOUNCE_MS = 350;
/** Quotes of 0x are renewed this often while the form is open. */
const REQUOTE_MS = 12_000;

interface Request {
  exchange: Exchange;
  from: Token;
  to: Token;
  amount: bigint | null;
  slippageBps: bigint;
}

function poolRoute({ exchange, from, to, amount, slippageBps }: Request): Route | null {
  const { client, config, msw, pools, rewardVault } = exchange;
  if (!amount) return null;
  const poolOf = (token: Token) => pools.find((p) => p.state.tokenMint.equals(token.mint));
  const bps = feeBps(config);
  const [first, second] = [poolOf(from), poolOf(to)];
  const price = (pool: typeof first) => Number(spotPrice(reservesOf(pool!))) / 2 ** 64;
  const keep = 1 - Number(bps) / 10_000;
  const base = { source: "pool", feeOnTop: false, networkFee: NETWORK_FEE_LAMPORTS } as const;
  const refundOf = (fee: bigint, pool: typeof first) =>
    estimateRefund(fee, pool!, pools, config, rewardVault);

  if (from === SOL || to === SOL) {
    const isBuy = from === SOL;
    const [token, pool] = isBuy ? [to, second] : [from, first];
    const quote = pool && quoteExactIn(isBuy, amount, reservesOf(pool), bps);
    if (!quote) return null;
    const output = isBuy ? quote.token : quote.sol;
    // Compared with a tiny trade at the current price.
    const ideal = Number(amount) * keep * (isBuy ? 1 / price(pool) : price(pool));
    return {
      ...base,
      output,
      minimum: withSlippage(output, slippageBps),
      fee: quote.fee,
      refund: refundOf(quote.fee, pool),
      impact: 1 - Number(output) / ideal,
      build: (user) => client.swap(user, token, isBuy, quote, slippageBps, config, msw),
    };
  }
  const hop = first && second && first !== second && quoteTwoHop(first, second, amount, bps);
  if (!hop) return null;
  const output = hop.second.token;
  const minimum = withSlippage(output, slippageBps);
  return {
    ...base,
    output,
    minimum,
    fee: hop.first.fee + hop.second.fee,
    refund: refundOf(hop.first.fee, first) + refundOf(hop.second.fee, second),
    impact: 1 - Number(output) / ((Number(amount) * keep ** 2 * price(first)) / price(second)),
    build: (user) => client.swapTwoHop(user, from, to, amount, minimum, config, msw),
  };
}

interface Answer {
  key: string;
  quote?: ZeroExQuote;
  /** Lamports the trade is worth; only for swaps from token to token. */
  value?: bigint;
  error?: string;
}

export function useRoute(request: Request): { route: Route | null; loading: boolean; error?: string } {
  const { exchange, from, to, amount, slippageBps } = request;
  const { client, config, msw, zeroEx } = exchange;
  const { publicKey } = useWallet();
  const { connection } = useConnection();
  const [answer, setAnswer] = useState<Answer>({ key: "" });

  // The fee comes off the SOL side, so that a trade never costs more than was entered.
  const toSell = amount && from === SOL ? amount - feeOf(amount, config) : amount;
  // 0x wants to know who trades; before a wallet is connected any existing one will do.
  const taker = (publicKey ?? config.params.treasury).toBase58();
  const [sell, buy] = [from.mint.toBase58(), to.mint.toBase58()];
  const useZeroEx =
    zeroEx.enabled && exchange.isOnZeroEx(from) && exchange.isOnZeroEx(to) && sell !== buy;
  const key =
    useZeroEx && toSell && toSell > 0n ? [sell, buy, toSell, taker, slippageBps].join() : "";
  const isPair = from === SOL || to === SOL;

  useEffect(() => {
    if (!key) return;
    let current = true;
    const amount = key.split(",")[2]!;
    const params = { taker, slippage: String(slippageBps) };
    const ask = async () => {
      try {
        const [quote, worth] = await Promise.all([
          fetchZeroExQuote({ sell, buy, amount, ...params }),
          isPair ? null : fetchZeroExQuote({ sell, buy: SOL.mint.toBase58(), amount, ...params }),
        ]);
        if (current) setAnswer({ key, quote, value: worth ? BigInt(worth.amountOut) : undefined });
      } catch (error) {
        if (current) setAnswer({ key, error: (error as Error).message });
      }
    };
    const start = setTimeout(ask, DEBOUNCE_MS);
    const timer = setInterval(() => document.hidden || void ask(), REQUOTE_MS);
    return () => {
      current = false;
      clearTimeout(start);
      clearInterval(timer);
    };
  }, [key]);

  const inPool = poolRoute(request);
  const isCurrent = key !== "" && answer.key === key;
  const loading = key !== "" && !isCurrent;
  let external: Route | null = null;
  if (isCurrent && answer.quote && amount) {
    const { quote } = answer;
    const [out, minimum] = [BigInt(quote.amountOut), BigInt(quote.minAmountOut)];
    const fee = feeOf(from === SOL ? amount : to === SOL ? out : (answer.value ?? 0n), config);
    const deducted = to === SOL ? fee : 0n;
    external = {
      source: "0x",
      output: out - deducted,
      minimum: minimum - deducted,
      fee,
      feeOnTop: !isPair,
      refund: estimateRefund(fee, null, exchange.pools, config, exchange.rewardVault),
      impact: null,
      networkFee: EXTERNAL_NETWORK_FEE_LAMPORTS,
      build: async (user) => ({
        instructions: await client.externalSwap(user, routeInstructions(quote, user), fee, config, msw),
        lookupTables: await loadLookupTables(connection, [
          ...quote.lookupTables,
          ...(zeroEx.lookupTable ? [zeroEx.lookupTable] : []),
        ]),
      }),
    };
  }
  // Pools nobody vetted earn no refund and only step in where 0x has nothing.
  const isVetted = [from, to].every(
    (t) =>
      t === SOL ||
      exchange.pools.some((p) => p.state.refundsEnabled && p.state.tokenMint.equals(t.mint)),
  );
  const route =
    external && (!inPool || !isVetted || external.output > inPool.output) ? external : inPool;
  return {
    route: loading && !isVetted ? null : route,
    loading,
    error: route || loading ? undefined : isCurrent ? answer.error : undefined,
  };
}
