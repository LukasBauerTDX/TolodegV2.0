// Mirrors programs/moonswap/src/math.rs so quotes match on-chain results exactly.

const BPS = 10_000n;

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

export interface Fees {
  lpFeeBps: bigint;
  protocolFeeBps: bigint;
}

/** Output for an exact input; 0n if the trade is not possible. */
export function quoteExactIn(
  amountIn: bigint,
  reserveIn: bigint,
  reserveOut: bigint,
  fees: Fees,
): bigint {
  if (amountIn <= 0n || reserveIn <= 0n || reserveOut <= 0n) return 0n;
  const net = amountIn - ceilDiv(amountIn * (fees.lpFeeBps + fees.protocolFeeBps), BPS);
  return (net * reserveOut) / (reserveIn + net);
}

/** Counterpart of `amount` at the current pool ratio, rounded up like on-chain. */
export function matchingDeposit(amount: bigint, reserve: bigint, reserveOther: bigint): bigint {
  return reserve === 0n ? 0n : ceilDiv(amount * reserveOther, reserve);
}

export function withSlippage(amount: bigint, slippageBps: bigint): bigint {
  return (amount * (BPS - slippageBps)) / BPS;
}

/** "1.5" -> 1500000000n; null for anything that is not a plain decimal number. */
export function parseAmount(text: string, decimals: number): bigint | null {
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
