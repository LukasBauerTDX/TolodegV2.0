import assert from "node:assert/strict";
import { test } from "node:test";
import { formatAmount, matchingDeposit, parseAmount, quoteExactIn } from "./math.ts";

const fees = { lpFeeBps: 25n, protocolFeeBps: 5n };

test("quotes equal the values asserted in the program tests", () => {
  assert.equal(quoteExactIn(1_000n, 1_000_000n, 1_000_000n, fees), 996n);
  assert.equal(
    quoteExactIn(10_000_000_000n, 1_000_000_000_000n, 100_000_000_000n, fees),
    987_158_034n,
  );
  assert.equal(quoteExactIn(0n, 1n, 1n, fees), 0n);
});

test("amounts are parsed without floating point errors", () => {
  assert.equal(parseAmount("0.1", 9), 100_000_000n);
  assert.equal(parseAmount("1,5", 6), 1_500_000n);
  assert.equal(parseAmount(".5", 1), 5n);
  assert.equal(parseAmount("18446744073.709551615", 9), 18_446_744_073_709_551_615n);
  for (const bad of ["", ".", "-1", "1e9", "abc", "1.2.3", "0.1234567"]) {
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
