import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Q64,
  formatAmount,
  matchingDeposit,
  parseAmount,
  parsePrice,
  priceToNumber,
  quoteExactIn,
  solForTokens,
  spotPrice,
} from "./math.ts";

const million = { sol: 1_000_000n, token: 1_000_000n };
const pool = { sol: 1_000_000_000_000n, token: 100_000_000_000n };

test("quotes equal the values asserted in the program tests", () => {
  assert.deepEqual(quoteExactIn(true, 1_000n, million, 30n), { sol: 1_000n, token: 996n, fee: 3n });
  assert.deepEqual(quoteExactIn(false, 1_000n, million, 30n), { sol: 996n, token: 1_000n, fee: 3n });
  assert.equal(quoteExactIn(true, 10_000_000_000n, pool, 30n)?.token, 987_158_034n);
  assert.equal(quoteExactIn(true, 0n, million, 30n), null);
});

test("buying back a debt needs just enough SOL", () => {
  const sol = solForTokens(1_000_000_000n, pool, 30n)!;
  assert.ok(quoteExactIn(true, sol, pool, 30n)!.token >= 1_000_000_000n);
  assert.ok(quoteExactIn(true, sol - 1_000n, pool, 30n)!.token < 1_000_000_000n);
  assert.equal(solForTokens(pool.token, pool, 30n), null);
});

test("prices convert between text, Q64.64 and numbers", () => {
  // 0.01 SOL for one token with 6 decimals = 10 lamports per base unit
  assert.equal(parsePrice("0,01", 6), 10n * Q64);
  assert.equal(parsePrice("0.01", 6), spotPrice(pool));
  assert.ok(Math.abs(priceToNumber(spotPrice(pool), 6) - 0.01) < 1e-15);
  // Tiny prices keep their precision.
  assert.ok(Math.abs(priceToNumber(parsePrice("0.00000123456", 9)!, 9) - 1.23456e-6) < 1e-14);
  for (const bad of ["", "0", "-1", "x"]) assert.equal(parsePrice(bad, 6), null);
});

test("amounts are parsed without floating point errors", () => {
  assert.equal(parseAmount("0.1", 9), 100_000_000n);
  assert.equal(parseAmount("1,5", 6), 1_500_000n);
  assert.equal(parseAmount("0,125", 6), 125_000n);
  assert.equal(parseAmount(".5", 1), 5n);
  assert.equal(parseAmount("18446744073.709551615", 9), 18_446_744_073_709_551_615n);
  for (const bad of ["", ".", "-1", "1e9", "abc", "1.2.3", "0.1234567", "1,500", "1,500,000"]) {
    assert.equal(parseAmount(bad, 6), null, bad);
  }
});

test("amounts are formatted exactly", () => {
  assert.equal(formatAmount(1_500_000n, 6), "1.5");
  assert.equal(formatAmount(1n, 9), "0.000000001");
  assert.equal(formatAmount(123_456_789n, 6, 2), "123.45");
  assert.equal(formatAmount(5n, 0), "5");
});

test("deposit ratio rounds up", () => {
  assert.equal(matchingDeposit(1n, 3n, 10n), 4n);
});
