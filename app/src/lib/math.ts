// Mirrors programs/moonswap/src/{math,price}.rs so quotes match on-chain results exactly.

const BPS = 10_000n;
export const Q64 = 1n << 64n;

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

export interface Reserves {
  sol: bigint;
  token: bigint;
}
export interface Quote {
  /** SOL paid (buy) or received (sell), after the fee. */
  sol: bigint;
  token: bigint;
  /** Trading fee in lamports. */
  fee: bigint;
}

/** Trade with an exact input: lamports for a buy, tokens for a sell. Null if impossible. */
export function quoteExactIn(
  isBuy: boolean,
  amountIn: bigint,
  { sol, token }: Reserves,
  feeBps: bigint,
): Quote | null {
  if (amountIn <= 0n || sol <= 0n || token <= 0n) return null;
  if (isBuy) {
    const fee = ceilDiv(amountIn * feeBps, BPS);
    const net = amountIn - fee;
    const out = (net * token) / (sol + net);
    return out > 0n ? { sol: amountIn, token: out, fee } : null;
  }
  const gross = (amountIn * sol) / (token + amountIn);
  const fee = ceilDiv(gross * feeBps, BPS);
  return gross > fee ? { sol: gross - fee, token: amountIn, fee } : null;
}

/** Lamports needed to buy exactly `tokens`; null if the pool holds too few. */
export function solForTokens(tokens: bigint, r: Reserves, feeBps: bigint): bigint | null {
  if (tokens >= r.token) return null;
  const net = ceilDiv(r.sol * tokens, r.token - tokens);
  return ceilDiv(net * BPS, BPS - feeBps);
}

/** Lamports per token base unit in Q64.64. */
export const spotPrice = (r: Reserves): bigint => (r.token > 0n ? (r.sol * Q64) / r.token : 0n);
export const tokensToLamports = (tokens: bigint, price: bigint) => (tokens * price) / Q64;
export const lamportsToTokens = (lamports: bigint, price: bigint) =>
  price > 0n ? (lamports * Q64) / price : 0n;

/** Digits after the decimal point kept when a price is typed in. */
const PRICE_DIGITS = 15;

/** "0,0123" SOL per whole token -> Q64.64; null if it is not a positive number. */
export function parsePrice(text: string, decimals: number): bigint | null {
  const value = parseAmount(text, PRICE_DIGITS);
  if (!value) return null;
  const price = (value * Q64) / 10n ** BigInt(PRICE_DIGITS - 9 + decimals);
  return price > 0n ? price : null;
}
/** Q64.64 -> SOL per whole token, for display only. */
/** Lamports per token base unit as Q64.64. */
export const toQ64 = (price: number) => BigInt(Math.round(price * 2 ** 64));
export const priceToNumber = (price: bigint, decimals: number) =>
  (Number(price) / Number(Q64)) * 10 ** (decimals - 9);

/** Counterpart of `amount` at the current pool ratio, rounded up like on-chain. */
export function matchingDeposit(amount: bigint, reserve: bigint, reserveOther: bigint): bigint {
  return reserve === 0n ? 0n : ceilDiv(amount * reserveOther, reserve);
}

export function withSlippage(amount: bigint, slippageBps: bigint): bigint {
  return (amount * (BPS - slippageBps)) / BPS;
}

/**
 * "1.5" -> 1500000000n; null for anything that is not a plain decimal number. A comma counts
 * as decimal point, because that is what many phone keyboards offer, unless it could just as
 * well separate thousands: "1,500" is rejected.
 */
export function parseAmount(text: string, decimals: number): bigint | null {
  if (/^[1-9]\d*,\d{3}$/.test(text.trim())) return null;
  const match = /^(\d*)(?:[.,](\d*))?$/.exec(text.trim());
  if (!match || !/\d/.test(text)) return null;
  const fraction = match[2] ?? "";
  if (fraction.length > decimals) return null;
  return BigInt((match[1] || "0") + fraction.padEnd(decimals, "0"));
}

/** Exact decimal string, optionally cut to `maxFraction` digits. */
export function formatAmount(amount: bigint, decimals: number, maxFraction = decimals): string {
  const digits = amount.toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits
    .slice(digits.length - decimals)
    .slice(0, maxFraction)
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}
