import { Keypair, PublicKey } from "@solana/web3.js";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { FILL_BYTES } from "../app/src/lib/jupiter.ts";

process.env.DB = ":memory:";
const { db } = await import("./db.ts");
const { HttpError } = await import("./http.ts");
const { paidFees, readSwap, results } = await import("./market.ts");
const { buildParams, parseQuote } = await import("./jupiter.ts");

const address = () => Keypair.generate().publicKey.toBase58();
const POOL = address();
const WSOL = "So11111111111111111111111111111111111111112";

beforeEach(() => db.exec("DELETE FROM trades; DELETE FROM widget_fees;"));

let tradeId = 0;
function spot(owner: string, isBuy: boolean, tokens: number, sol: number, kind = "swap") {
  db.prepare(
    `INSERT INTO trades (signature, event, pool, trader, kind, is_buy, sol, tokens, price, time)
     VALUES (?, 0, ?, ?, ?, ?, ?, ?, 1, ?)`,
  ).run(`sig${++tradeId}`, POOL, owner, kind, isBuy ? 1 : 0, String(sol), String(tokens), tradeId);
}

test("results use the average price paid", () => {
  const owner = address();
  spot(owner, true, 100, 1_000);
  spot(owner, true, 100, 3_000, "widget");
  spot(owner, false, 50, 1_500, "limitOrder");
  const [r] = results(owner);
  assert.deepEqual([r!.cost, r!.proceeds], [1_000, 1_500]);
  // More than was ever bought here: the cost is unknown, so nothing is claimed.
  spot(owner, false, 1_000, 99_999);
  assert.equal(results(owner).length, 1);
});

test("fees add up per trader", () => {
  const [a, b] = [address(), address()];
  const add = db.prepare("INSERT INTO widget_fees VALUES (?, ?, ?, 0)");
  add.run("x", a, "9007199254740993");
  add.run("y", a, "2");
  add.run("z", b, "5");
  assert.equal(paidFees(a), 9_007_199_254_740_995n);
  assert.equal(paidFees(address()), 0n);
});

// --- swaps in Jupiter's widget, read from balances

const [trader, maker, feeAccount, referral] = [address(), address(), address(), address()];
const [JUP, WIF, USDC] = [address(), address(), address()];
type Holding = [account: number, mint: string, amount: number, owner?: string];
/**
 * `signers` come first in the list of accounts, then the fee account and five more. `sol` are
 * the lamports of these accounts before and after.
 */
function swap(signers: string[], sol: [number[], number[]], before: Holding[], after: Holding[]) {
  const accounts = [...signers, feeAccount, ...Array.from({ length: 5 }, address)];
  const keys = accounts.map((a) => new PublicKey(a));
  const lamports = (list: number[]) => accounts.map((_, i) => list[i] ?? 0);
  const balances = (list: Holding[]) =>
    list.map(([accountIndex, mint, amount, owner = trader]) => ({
      accountIndex,
      mint,
      owner,
      uiTokenAmount: { amount: String(amount), decimals: 6, uiAmount: null },
    }));
  return {
    meta: {
      err: null,
      fee: 5_000,
      preBalances: lamports(sol[0]),
      postBalances: lamports(sol[1]),
      preTokenBalances: balances(before),
      postTokenBalances: balances(after),
    },
    transaction: {
      signatures: [],
      message: {
        header: { numRequiredSignatures: signers.length },
        getAccountKeys: () => ({ keySegments: () => [keys] }),
      },
    },
  } as unknown as Parameters<typeof readSwap>[0];
}

test("a purchase counts neither the network fee nor deposits", () => {
  const bought = swap(
    [trader],
    [
      [10_000_000_000, 2_039_280],
      [9_000_000_000 - 5_000 - 2_039_280, 7_039_280, 2_039_280],
    ],
    [[1, WSOL, 0, referral], [5, JUP, 900, address()]],
    [[1, WSOL, 5_000_000, referral], [2, JUP, 500], [5, JUP, 400, address()]],
  );
  assert.deepEqual(readSwap(bought, feeAccount), {
    trader,
    feeMint: WSOL,
    fee: 5_000_000n,
    trades: [{ mint: JUP, isBuy: true, sol: 1_000_000_000n, tokens: 500n }],
  });
});

test("a sale counts SOL and wrapped SOL", () => {
  const sold = (sol: number, wrapped: number) =>
    readSwap(
      swap(
        [trader],
        [[1_000_000], [995_000 + sol]],
        [[1, WSOL, 0, referral], [2, JUP, 500], [3, WSOL, 0]],
        [[1, WSOL, 35, referral], [2, JUP, 100], [3, WSOL, wrapped]],
      ),
      feeAccount,
    )!.trades;
  const expected = [{ mint: JUP, isBuy: false, sol: 7_000n, tokens: 400n }];
  assert.deepEqual(sold(7_000, 0), expected);
  assert.deepEqual(sold(0, 7_000), expected);
});

test("a market maker who signs and pays the network fee is not the trader", () => {
  const swapped = swap(
    [maker, trader],
    [[9_000_000, 1_000_000], [8_995_000, 1_000_000]],
    [[2, USDC, 10, referral], [3, USDC, 1_000], [4, WIF, 0], [5, WIF, 90, maker], [6, USDC, 0, maker]],
    [[2, USDC, 15, referral], [3, USDC, 0], [4, WIF, 30], [5, WIF, 60, maker], [6, USDC, 995, maker]],
  );
  // What a swap without SOL was worth follows from its fee.
  assert.deepEqual(readSwap(swapped, feeAccount), {
    trader,
    feeMint: USDC,
    fee: 5n,
    trades: [
      { mint: USDC, isBuy: false, sol: null, tokens: 1_000n },
      { mint: WIF, isBuy: true, sol: null, tokens: 30n },
    ],
  });
});

test("withdrawals and transfers into the fee account are no swaps", () => {
  const holdings = (n: number): Holding[] => [[1, WSOL, n, referral]];
  const claim = swap([trader], [[1_000_000], [995_000]], holdings(50), holdings(0));
  assert.equal(readSwap(claim, feeAccount), null);
  const gift = swap([trader], [[1_000_000], [900_000]], holdings(0), holdings(95_000));
  assert.equal(readSwap(gift, feeAccount), null);
});

// --- format of Jupiter

test("requests to Jupiter leave room for the order and are checked", () => {
  const request = {
    sell: WSOL,
    buy: JUP,
    amount: "18446744073709551615",
    taker: trader,
    slippage: "50",
  };
  assert.deepEqual(buildParams(request), {
    inputMint: WSOL,
    outputMint: JUP,
    amount: "18446744073709551615",
    taker: trader,
    slippageBps: "50",
    maxBytes: String(1_232 - FILL_BYTES),
  });
  assert.equal(buildParams({ ...request, receiver: maker }).nativeDestinationAccount, maker);
  for (const change of [
    { amount: "0" },
    { amount: "1e9" },
    { amount: "18446744073709551616" },
    { buy: WSOL },
    { taker: "x&y=1" },
    { receiver: "x" },
    { slippage: "9999" },
  ])
    assert.throws(() => buildParams({ ...request, ...change }), HttpError);
});

test("answers of Jupiter are normalized", () => {
  const ix = (data: string) => ({
    programId: JUP,
    accounts: [{ pubkey: trader, isSigner: true, isWritable: false }],
    data,
  });
  const price = Buffer.alloc(9);
  price[0] = 3;
  price.writeBigUInt64LE(77n, 1);
  const answer = {
    outAmount: "9007199254740993",
    otherAmountThreshold: "9007199254740992",
    computeBudgetInstructions: [ix(price.toString("base64"))],
    setupInstructions: [ix("AQ==")],
    swapInstruction: ix("Ag=="),
    cleanupInstruction: ix("Aw=="),
    otherInstructions: [ix("BA==")],
    addressesByLookupTableAddress: { [WIF]: [JUP] },
  };
  const quote = parseQuote(answer);
  assert.deepEqual(quote.instructions.map((i) => i.data), ["AQ==", "Ag==", "Aw==", "BA=="]);
  assert.deepEqual(quote.instructions[0], ix("AQ=="));
  assert.deepEqual(
    [quote.amountOut, quote.minAmountOut, quote.unitPrice, quote.lookupTables],
    ["9007199254740993", "9007199254740992", "77", [WIF]],
  );
  assert.throws(() => parseQuote({ error: "x" }));
});
