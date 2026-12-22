// End-to-end check of client, keeper and API against a local validator:
//   npm run localnet    (first terminal)
//   npm run setup && npm run test:e2e
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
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
  feeOf,
  quoteTwoHop,
  reservesOf,
  shareMintAddress,
  viewPosition,
  type Token,
} from "../app/src/lib/moonswap.ts";
import type { TradeResult, ZeroExInfo, ZeroExQuote } from "../app/src/lib/api.ts";
import { compile, loadLookupTables, routeInstructions } from "../app/src/lib/zeroex.ts";
import { RPC_URL, connect, loadWallet, requireLocalnet, send, sendVersioned } from "./common.ts";
import { ONE_SOL, UNIT, listToken } from "./market.ts";

requireLocalnet();
const PORT = 8799;
const MOCK = "http://127.0.0.1:8798";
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
const env = {
  ...process.env,
  RPC_URL,
  DB: join(dir, "api.db"),
  API_URL: `http://127.0.0.1:${PORT}`,
  ZEROEX_URL: MOCK,
  GECKO_URL: `${MOCK}/api/v2`,
  TOKEN_LIST: "deployments/mock-tokens.json",
};
const launch = (file: string, more: Record<string, string>) =>
  spawn(process.execPath, ["--import", "tsx", file, "--quiet"], {
    env: { ...env, ...more },
    stdio: ["ignore", "inherit", "inherit"],
  });
const services = [launch("scripts/mock-0x.ts", { PORT: "8798" })];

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
  await until("mock of 0x is ready", () =>
    fetch(MOCK).then(
      () => true,
      () => false,
    ),
  );
  services.push(
    launch("services/api.ts", { PORT: String(PORT) }),
    launch("services/keeper.ts", { WALLET: join(dir, "keeper.json") }),
  );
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
  const mswStaked = await balance(msw);
  const claim = await send(connection, user, await client.unstake(me, msw, 0n));
  // Look at the vault in this transaction only: the reward of a few seconds is less than the network
  // fee, and keepers keep paying into the vault.
  const { meta, transaction } = (await connection.getTransaction(claim, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  }))!;
  const vault = transaction.message.staticAccountKeys.findIndex((k) => k.equals(STAKE_REWARDS));
  assert(meta!.postBalances[vault]! < meta!.preBalances[vault]!);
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

  const results: TradeResult[] = await get(`/results?owner=${me.toBase58()}`);
  // Long, short, take-profit and liquidation, plus the spot sale and the hop
  const count = (kind: string) => results.filter((r) => r.kind === kind).length;
  assert.deepEqual([count("long"), count("short"), count("spot")], [3, 1, 2]);
  assert.equal(results.filter((r) => r.liquidated).length, 1);

  // --- 0x: tokens whose pools the app does not vouch for
  const info: ZeroExInfo = await get("/0x/info");
  assert(info.enabled && info.lookupTable && info.tokens.length === 2);
  const [orbit, nova] = await client.tokens(info.tokens.map((t) => new PublicKey(t.mint)));
  assert(orbit && nova);
  const swapThroughZeroEx = async (from: Token, to: Token, amount: bigint, value?: bigint) => {
    const [fromSol, toSol] = [from === SOL, to === SOL];
    const params = new URLSearchParams({
      sell: from.mint.toBase58(),
      buy: to.mint.toBase58(),
      amount: String(fromSol ? amount - feeOf(amount, config) : amount),
      taker: me.toBase58(),
      slippage: "50",
    });
    const quote: ZeroExQuote = await get(`/0x/quote?${params}`);
    const out = BigInt(quote.amountOut);
    const fee = feeOf(fromSol ? amount : toSol ? out : value!, config);
    const before = [await balance(to), await balance(msw!)];
    const ixs = await client.externalSwap(me, routeInstructions(quote, me), fee, config, msw!);
    const tables = await loadLookupTables(connection, [...quote.lookupTables, info.lookupTable!]);
    assert.equal(tables.length, 2);
    await sendVersioned(connection, user, ixs, tables);
    const size = compile(me, me.toBase58(), ixs, tables).serialize().length;
    const gain = (await balance(to)) - before[0]!;
    if (toSol) close(gain, out - fee, 5n);
    else assert.equal(gain, out);
    const refund = (await balance(msw!)) - before[1]!;
    close(refund, estimateRefund(fee, null, await client.pools(), config, 1n << 63n));
    console.log({ through0x: `${from.symbol} -> ${to.symbol}`, out, fee, refund, bytes: size });
    return out;
  };
  const orbits = await swapThroughZeroEx(SOL, orbit, 2n * ONE_SOL);
  await swapThroughZeroEx(orbit, nova, orbits / 4n, ONE_SOL / 2n);
  await swapThroughZeroEx(orbit, SOL, orbits / 4n);

  // Limit orders without a pool: the keeper delivers through 0x.
  const place = async (isBuy: boolean, amount: bigint, minimum: bigint) =>
    run(await client.placeOrder(me, orbit, isBuy, amount, minimum, 0n, msw!, false));
  const held = [await balance(orbit), await balance(msw)];
  await place(true, ONE_SOL, (orbits * 49n) / 100n);
  await place(true, ONE_SOL, orbits); // far below the market: stays open
  await until("keeper fills a buy through 0x", async () => (await client.orders(me)).length === 1);
  assert((await balance(orbit)) >= held[0]! + (orbits * 49n) / 100n);
  assert((await balance(msw)) > held[1]!);
  await place(false, orbits / 4n, (ONE_SOL * 48n) / 100n);
  await until("keeper fills a sale through 0x", async () => (await client.orders(me)).length === 1);
  await run(await client.cancelOrder((await client.orders(me))[0]!, orbit));

  // The indexer reads those trades from balances: 3 swaps (one with two sides), 2 orders.
  const isExternal = (t: any) => [orbit, nova].some((x) => x.mint.toBase58() === t.pool);
  await until("API has the trades through 0x", async () => {
    const all = await get(`/trades?trader=${me.toBase58()}`);
    return all.filter(isExternal).length === 6;
  });
  const trades = await get(`/trades?trader=${me.toBase58()}`);
  const first = trades.findLast((t: any) => t.pool === orbit.mint.toBase58());
  assert.deepEqual([first.kind, first.isBuy, BigInt(first.tokens)], ["external", true, orbits]);
  close(BigInt(first.sol), 2n * ONE_SOL, 1n);

  await until("prices from outside", async () => {
    const stats = (await get("/external/stats"))[orbit.mint.toBase58()];
    return stats && Math.abs(stats.price / first.price - 1) < 0.02;
  });
  const chart = await get(`/external/candles?mint=${orbit.mint.toBase58()}&interval=60`);
  assert(Math.abs(chart.at(-1).close / first.price - 1) < 0.02);
  assert.equal((await get("/0x/quote?sell=x")).error, "Invalid address.");
  console.log("e2e ok");
} finally {
  for (const service of services) service.kill();
}
