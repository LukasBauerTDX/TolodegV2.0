import { Keypair, PublicKey } from "@solana/web3.js";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

process.env.DB = ":memory:";
const { db } = await import("./db.ts");
const { HttpError } = await import("./http.ts");
const { externalTrades, results } = await import("./market.ts");
const { parseQuote, requestBody } = await import("./zeroex.ts");
const { OWN_BYTES } = await import("../app/src/lib/zeroex.ts");

const address = () => Keypair.generate().publicKey.toBase58();
const POOL = address();
const WSOL = "So11111111111111111111111111111111111111112";

beforeEach(() => db.exec("DELETE FROM trades; DELETE FROM closed_positions;"));

let tradeId = 0;
function spot(owner: string, isBuy: boolean, tokens: number, sol: number, kind = "swap") {
  db.prepare(
    `INSERT INTO trades (signature, event, pool, trader, kind, is_buy, sol, tokens, price, time)
     VALUES (?, 0, ?, ?, ?, ?, ?, ?, 1, ?)`,
  ).run(`sig${++tradeId}`, POOL, owner, kind, isBuy ? 1 : 0, String(sol), String(tokens), tradeId);
}

test("spot results use the average price paid", () => {
  const owner = address();
  spot(owner, true, 100, 1_000);
  spot(owner, true, 100, 3_000, "external");
  spot(owner, false, 50, 1_500, "limitOrder");
  const [r] = results(owner);
  assert.deepEqual([r!.cost, r!.proceeds], [1_000, 1_500]);
  // More than was ever bought here: the cost is unknown, so nothing is claimed.
  spot(owner, false, 1_000, 99_999);
  assert.equal(results(owner).length, 1);
});

// --- trades through 0x, read from balances

const trader = address();
type Holding = [index: number, mint: string, amount: number, owner?: string];
const balances = (list: Holding[]) =>
  list.map(([accountIndex, mint, amount, owner = trader]) => ({
    accountIndex,
    mint,
    owner,
    uiTokenAmount: { amount: String(amount), decimals: 6, uiAmount: null },
  }));
const tx = (sol: [number[], number[]], before: Holding[], after: Holding[]) => ({
  meta: {
    err: null,
    fee: 5_000,
    preBalances: sol[0],
    postBalances: sol[1],
    preTokenBalances: balances(before),
    postTokenBalances: balances(after),
  },
});
const [JUP, WIF, MSW] = [address(), address(), address()];

test("a purchase through 0x counts neither network fee, deposits nor refund", () => {
  const bought = tx(
    [
      [10_000_000_000, 0, 0],
      [8_995_915_000 - 5_000, 2_039_280, 2_044_720 + 1_000],
    ],
    [[5, JUP, 900, address()]],
    [[1, JUP, 500], [2, MSW, 77], [5, JUP, 400, address()]],
  );
  const [t, ...others] = externalTrades(bought, trader, 0n, 77n);
  assert.equal(others.length, 0);
  assert.deepEqual(t, { mint: JUP, isBuy: true, sol: 1_000_000_000n, tokens: 500n });
});

test("a sale through 0x, also when it pays wrapped SOL", () => {
  const sold = (sol: number, wrapped: number) =>
    externalTrades(
      tx([[1_000_000, 1], [995_000 + sol, 1]], [[1, JUP, 500], [2, WSOL, 0]], [[1, JUP, 100], [2, WSOL, wrapped]]),
      trader,
      0n,
      0n,
    );
  const expected = [{ mint: JUP, isBuy: false, sol: 7_000n, tokens: 400n }];
  assert.deepEqual(sold(7_000, 0), expected);
  assert.deepEqual(sold(0, 7_000), expected);
});

test("token to token becomes a sale and a purchase of the same value", () => {
  const swapped = tx([[1_000_000, 1, 1], [900_000, 1, 1]], [[1, JUP, 500], [2, WIF, 0]], [[1, JUP, 0], [2, WIF, 30]]);
  assert.deepEqual(externalTrades(swapped, trader, 12_345n, 0n), [
    { mint: JUP, isBuy: false, sol: 12_345n, tokens: 500n },
    { mint: WIF, isBuy: true, sol: 12_345n, tokens: 30n },
  ]);
  const onlyFee = tx([[1_000_000], [900_000]], [], []);
  assert.deepEqual(externalTrades(onlyFee, trader, 1n, 0n), []);
});

// --- format of 0x

test("requests to 0x keep big amounts exact and mark native SOL", () => {
  const request = { sell: WSOL, buy: JUP, amount: "18446744073709551615", taker: trader, slippage: "50", use: "fill" as const };
  const body = requestBody(request);
  assert(body.includes('"amount_in":18446744073709551615,'));
  const { token_in, token_out, taker, slippage_bps, transaction_version, ...rest } = JSON.parse(body);
  assert.deepEqual(
    [token_in, token_out, taker, slippage_bps, transaction_version],
    ["So" + "1".repeat(41), JUP, trader, 50, "v0"],
  );
  assert.equal(rest.reserve_transaction_bytes, OWN_BYTES.fill);
  for (const change of [
    { amount: "0" },
    { amount: "1e9" },
    { amount: "18446744073709551616" },
    { buy: WSOL },
    { taker: '","x":"' },
    { slippage: "9999" },
  ])
    assert.throws(() => requestBody({ ...request, ...change }), HttpError);
});

test("answers of 0x are normalized", () => {
  const program = new PublicKey(JUP);
  const quote = parseQuote(
    `{"amount_out": 9007199254740993, "min_amount_out": 9007199254740992, "instructions": [{
      "program_id": [${program.toBytes()}], "data": [1, 2, 255],
      "accounts": [{"pubkey": [${new PublicKey(trader).toBytes()}], "is_signer": true, "is_writable": false}]
    }], "address_lookup_tables": ["${WIF}"]}`,
  );
  assert.deepEqual(quote, {
    amountOut: "9007199254740993",
    minAmountOut: "9007199254740992",
    instructions: [
      {
        programId: JUP,
        accounts: [{ pubkey: trader, isSigner: true, isWritable: false }],
        data: "AQL/",
      },
    ],
    lookupTables: [WIF],
  });
  assert.throws(() => parseQuote('{"error": "x"}'));
});
