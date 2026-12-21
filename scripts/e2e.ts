// End-to-end check of client, keeper and API against a local validator:
//   npm run localnet    (first terminal)
//   npm run setup && npm run test:e2e
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { createPrivateKey, sign } from "node:crypto";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  lamportsToTokens,
  quoteExactIn,
  spotPrice,
  tokensToLamports,
  withSlippage,
} from "../app/src/lib/math.ts";
import {
  MoonSwapClient,
  REWARD_VAULT,
  claimable,
  SOL,
  STAKE_REWARDS,
  estimateRefund,
  feeBps,
  quoteTwoHop,
  reservesOf,
  shareMintAddress,
  viewPosition,
  type Token,
} from "../app/src/lib/moonswap.ts";
import type { TradeResult } from "../app/src/lib/social.ts";
import { RPC_URL, connect, loadWallet, requireLocalnet, send } from "./common.ts";
import { ONE_SOL, UNIT, listToken } from "./market.ts";

requireLocalnet();
const PORT = 8799;
const connection = await connect();
const admin = loadWallet();
const client = new MoonSwapClient(connection);
const config = (await client.config())!;
const [msw] = await client.tokens([config.mswMint]);
assert(msw);
assert.deepEqual([msw.symbol, msw.name], ["MSW", "MoonSwap"]);

const listing = { poolTokens: 100_000n, poolSol: 1_000n };
const token = await listToken(connection, client, admin, { ...listing, name: "A", symbol: "AAA" });
const other = await listToken(connection, client, admin, { ...listing, name: "B", symbol: "BBB" });

/** Wallet that only owns SOL. */
async function newWallet(sol: bigint): Promise<Keypair> {
  const wallet = Keypair.generate();
  await send(connection, admin, [
    SystemProgram.transfer({
      fromPubkey: admin.publicKey,
      toPubkey: wallet.publicKey,
      lamports: sol * ONE_SOL,
    }),
  ]);
  return wallet;
}

const user = await newWallet(100n);
const me = user.publicKey;
const balance = (t: Token) => client.balance(me, t);

const dir = mkdtempSync(join(tmpdir(), "moonswap-e2e-"));
writeFileSync(join(dir, "keeper.json"), JSON.stringify([...(await newWallet(5n)).secretKey]));
const env = { ...process.env, RPC_URL, PORT: String(PORT), DB: join(dir, "api.db") };
const services = ["api", "keeper"].map((name) =>
  spawn(process.execPath, ["--import", "tsx", `services/${name}.ts`], {
    env: { ...env, WALLET: join(dir, "keeper.json") },
    stdio: ["ignore", "inherit", "inherit"],
  }),
);

async function run(ixs: TransactionInstruction[]) {
  const tx = new Transaction({ feePayer: me, recentBlockhash: me.toBase58() }).add(...ixs);
  const size = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length;
  assert(size <= 1_232);
  await send(connection, user, ixs);
  return size;
}
async function until(what: string, done: () => Promise<boolean>) {
  const start = Date.now();
  while (!(await done())) {
    assert(Date.now() - start < 120_000, `timeout: ${what}`);
    await new Promise((r) => setTimeout(r, 1_000));
  }
  console.log(`${what}: ${Math.round((Date.now() - start) / 1_000)} s`);
}
/** Within `permille` thousandths. */
function close(a: bigint, b: bigint, permille = 1n) {
  const diff = a > b ? a - b : b - a;
  assert(b > 0n && diff * 1_000n <= b * permille, `${a} is not close to ${b}`);
}
const pool = async (t = token) => (await client.pool(t.mint))!;

async function market(isBuy: boolean, amountIn: bigint) {
  const [p, pools, vault] = [
    await pool(),
    await client.pools(),
    await client.tokenBalance(REWARD_VAULT),
  ];
  const quote = quoteExactIn(isBuy, amountIn, reservesOf(p), feeBps(config))!;
  const refund = estimateRefund(quote.fee, p, pools, (await client.config())!, vault);
  const before = [await balance(token), await balance(msw!)];
  const bytes = await run(await client.swap(me, token, isBuy, quote, 0n, config, msw!));
  const tokens = (await balance(token)) - before[0]!;
  assert.equal(tokens, isBuy ? quote.token : -quote.token, "quote must match the chain");
  const msgain = (await balance(msw!)) - before[1]!;
  close(msgain, refund);
  console.log({ side: isBuy ? "buy" : "sell", ...quote, msgain, bytes });
}

try {
  await market(true, 5n * ONE_SOL);
  await market(false, 100n * UNIT);

  // token -> SOL -> token
  const hop = quoteTwoHop(await pool(), await pool(other), 50n * UNIT, feeBps(config))!;
  const out = hop.second.token;
  await run(await client.swapTwoHop(me, token, other, 50n * UNIT, out, config, msw));
  assert.equal(await balance(other), out);

  // A limit order that is good right away, one that has to wait and is cancelled.
  const price = spotPrice(reservesOf(await pool()));
  const before = await balance(token);
  const minimum = lamportsToTokens(ONE_SOL, (price * 101n) / 100n);
  await run(await client.placeOrder(me, token, true, ONE_SOL, minimum, 0n, msw));
  await run(await client.placeOrder(me, token, true, ONE_SOL, minimum * 2n, 0n, msw));
  await until("keeper executes the limit order", async () => (await client.orders(me)).length === 1);
  assert((await balance(token)) >= before + minimum);
  const solBefore = await balance(SOL);
  await run(await client.cancelOrder((await client.orders(me))[0]!, token));
  assert((await balance(SOL)) > solBefore + ONE_SOL);

  // Long and short: the predicted equity is what closing really pays out.
  for (const isLong of [true, false]) {
    const now = spotPrice(reservesOf(await pool()));
    const size = 10n * ONE_SOL;
    const params = {
      isLong,
      collateral: 5n * ONE_SOL,
      borrow: isLong ? size - 5n * ONE_SOL : lamportsToTokens(size, now),
      minAmountOut: withSlippage(isLong ? lamportsToTokens(size, now) : size, 200n),
      takeProfit: 0n,
      stopLoss: 0n,
    };
    const bytes = await run(await client.openPosition(me, token, params, config, msw));
    const [position] = await client.positions(me);
    const lend = (await client.lendPools()).find((l) =>
      l.state.mint.equals(isLong ? SOL.mint : token.mint),
    )!;
    const view = viewPosition(position!, await pool(), lend, config);
    assert(!view.isLiquidatable);
    assert(isLong ? view.liquidationPrice < now : view.liquidationPrice > now);
    const wallet = await balance(SOL);
    const ixs = await client.closePosition(me, position!, token, 0n, config, msw);
    const rent = await connection.getMinimumBalanceForRentExemption(0);
    await run(ixs);
    const received = (await balance(SOL)) - wallet;
    // Rent of three accounts and the unused tip come back on top.
    assert(received > view.equity && received < view.equity + 20n * BigInt(rent), `${received}`);
    console.log({ isLong, equity: view.equity, received, leverage: view.leverage, bytes });
  }

  // The keeper takes profit once the price has moved far enough for long enough.
  const start = spotPrice(reservesOf(await pool()));
  const targets = { takeProfit: (start * 104n) / 100n, stopLoss: start / 2n };
  const long = { isLong: true, collateral: ONE_SOL, borrow: ONE_SOL, minAmountOut: 0n, ...targets };
  await run(await client.openPosition(me, token, long, config, msw));
  const push = quoteExactIn(true, 40n * ONE_SOL, reservesOf(await pool()), feeBps(config))!;
  await send(connection, admin, await client.swap(admin.publicKey, token, true, push, 0n, config, msw));
  // Meanwhile a crash of the other token liquidates a long with the highest leverage.
  const risky = { isLong: true, collateral: ONE_SOL, borrow: 4n * ONE_SOL, minAmountOut: 0n };
  const none = { takeProfit: 0n, stopLoss: 0n };
  await run(await client.openPosition(me, other, { ...risky, ...none }, config, msw));
  const crash = quoteExactIn(false, 8_500n * UNIT, reservesOf(await pool(other)), feeBps(config))!;
  await send(connection, admin, await client.swap(admin.publicKey, other, false, crash, 0n, config, msw));
  await until("keeper takes profit and liquidates", async () => {
    return (await client.positions(me)).length === 0;
  });

  // Lending
  await run(await client.lend(me, SOL, 2n * ONE_SOL));
  const shares = await balance({
    ...SOL,
    mint: shareMintAddress(SOL.mint),
    program: TOKEN_PROGRAM_ID,
  });
  const beforeWithdraw = await balance(SOL);
  await run(await client.withdraw(me, SOL, shares));
  close((await balance(SOL)) - beforeWithdraw, 2n * ONE_SOL, 2n);

  // Staking: the rewards of collected fees arrive little by little.
  await run(await client.stake(me, msw, 5n * UNIT));
  const collect = await client.collectProtocolFees(me, token.mint, config.params.treasury);
  await run(collect);
  await until("staking earns SOL", async () => {
    return claimable((await client.stakePool())!, (await client.stakeOf(me))!) > 0n;
  });
  const [vault, mswStaked] = [await client.tokenBalance(STAKE_REWARDS), await balance(msw)];
  await run(await client.unstake(me, msw, 0n));
  // Only the vault shows it: a few seconds earn less than the network fee.
  assert((await client.tokenBalance(STAKE_REWARDS)) < vault);
  await run(await client.unstake(me, msw, 5n * UNIT));
  assert.equal(await balance(msw), mswStaked + 5n * UNIT);

  // Price history: 2 swaps, 1 hop, 1 order, 2 x open/close, 1 open, 1 push, 1 close = 11
  const address = (await pool()).address.toBase58();
  const get = async (path: string) => (await fetch(`http://127.0.0.1:${PORT}${path}`)).json();
  await until("API has all trades", async () => {
    return (await get(`/trades?pool=${address}`)).length === 11;
  });
  const candles = await get(`/candles?pool=${address}&interval=60`);
  const spot = Number(tokensToLamports(UNIT, spotPrice(reservesOf(await pool())))) / Number(UNIT);
  assert(Math.abs(candles.at(-1).close / spot - 1) < 1e-4);
  assert(candles.every((c: any, i: number) => i === 0 || c.time === candles[i - 1].time + 60));
  assert((await get("/stats"))[address].volume > Number(60n * ONE_SOL));
  const mine = await get(`/trades?trader=${me.toBase58()}`);
  assert.equal(mine.filter((t: any) => t.kind === "liquidation").length, 1);

  // Profile and shared trade
  const origin = "http://localhost:5173";
  const request = async (method: string, path: string, body?: object, session = "") => {
    const response = await fetch(`http://127.0.0.1:${PORT}${path}`, {
      method,
      headers: { origin, authorization: `Bearer ${session}`, "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const { nonce, message } = (await request("POST", "/challenge", { address: me.toBase58() })).body;
  const key = createPrivateKey({
    key: Buffer.concat([
      Buffer.from("302e020100300506032b657004220420", "hex"),
      user.secretKey.subarray(0, 32),
    ]),
    format: "der",
    type: "pkcs8",
  });
  const signature = sign(null, Buffer.from(message), key).toString("base64");
  const session = (await request("POST", "/session", { nonce, signature })).body.token;
  const results: TradeResult[] = await get(`/results?owner=${me.toBase58()}`);
  // Long, short, take-profit and liquidation, plus the spot sale and the hop
  const count = (kind: string) => results.filter((r) => r.kind === kind).length;
  assert.deepEqual([count("long"), count("short"), count("spot")], [3, 1, 2]);
  assert.equal(results.filter((r) => r.liquidated).length, 1);
  const win = results.find((r) => r.kind === "long" && r.proceeds > r.cost)!;
  const post = await request("POST", "/posts", { text: "gm", result: win.key }, session);
  assert.equal(post.status, 200);
  assert.deepEqual(post.body.result, win);
  assert.equal((await request("POST", "/posts", { text: "gm" }, "nobody")).status, 401);
  console.log("e2e ok");
} finally {
  for (const service of services) service.kill();
}
