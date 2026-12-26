// End-to-end check of client, server and keeper against a local validator:
//   npm run localnet    (first terminal)
//   npm run setup && npm run test:e2e
// Jupiter is replaced by scripts/mock-jupiter.ts, its referral program is the real one.
import { createSyncNativeInstruction, createTransferCheckedInstruction } from "@solana/spl-token";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SiteInfo, TradeResult } from "../app/src/lib/api.ts";
import { toRoute } from "../app/src/lib/jupiter.ts";
import { lamportsToTokens, quoteExactIn, spotPrice, tokensToLamports } from "../app/src/lib/math.ts";
import {
  MoonSwapClient,
  PROGRAM_ID,
  REWARD_VAULT,
  SOL,
  STAKE_REWARDS,
  ata,
  claimable,
  estimateRefund,
  feeBps,
  reservesOf,
  type Token,
} from "../app/src/lib/moonswap.ts";
import { parseQuote } from "../services/jupiter.ts";
import { feeAccount, findReferral } from "../services/referral.ts";
import { RPC_URL, connect, loadWallet, requireLocalnet, send } from "./common.ts";
import { ONE_SOL } from "./market.ts";

requireLocalnet();
const SITE = "http://127.0.0.1:8799";
const MOCK = "http://127.0.0.1:8798";
const MSW_UNIT = ONE_SOL;
const connection = await connect();
/** Admin, refund operator, keeper and owner of the referral account in one. */
const admin = loadWallet();
const client = new MoonSwapClient(connection);
const config = (await client.config())!;
const [found] = await client.tokens([config.mswMint]);
assert(found);
const msw = found;
assert.deepEqual([msw.symbol, msw.name], ["MSW", "MoonSwap"]);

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
const feeWallet = (await newWallet(1n)).publicKey;

process.env.TOKEN_LIST = "deployments/mock-tokens.json";
const env = {
  ...process.env,
  RPC_URL,
  DB: join(mkdtempSync(join(tmpdir(), "moonswap-e2e-")), "api.db"),
  API_URL: `${SITE}/api`,
  JUPITER_URL: MOCK,
  GECKO_URL: `${MOCK}/api/v2`,
  FEE_WALLET: feeWallet.toBase58(),
  INDEX_MS: "1000",
  KEEPER_MS: "1000",
  COLLECT_ABOVE_SOL: "0.005",
  REFERRAL_MINTS: "ORBIT",
};
const launch = (file: string, more: Record<string, string> = {}) =>
  spawn(process.execPath, ["--import", "tsx", file, "--quiet"], {
    env: { ...env, ...more },
    stdio: ["ignore", "inherit", "inherit"],
  });
const services = [launch("scripts/mock-jupiter.ts", { PORT: "8798" })];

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
    assert(Date.now() - start < 60_000, `timeout: ${what}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  console.log(`${what}: ${Math.round((Date.now() - start) / 1_000)} s`);
}
const isUp = (url: string) => () =>
  fetch(url).then(
    () => true,
    () => false,
  );
/** Within `permille` thousandths. */
function close(a: bigint, b: bigint, permille = 1n) {
  const diff = a > b ? a - b : b - a;
  assert(b > 0n && diff * 1_000n <= b * permille, `${a} is not close to ${b}`);
}
const pool = async () => (await client.pool(msw.mint))!;
const refundOf = async (fee: bigint) =>
  estimateRefund(fee, {
    config: (await client.config())!,
    mswPool: await pool(),
    rewardVault: await client.tokenBalance(REWARD_VAULT),
  });
const get = async (path: string) => (await fetch(`${SITE}/api${path}`)).json();
const post = (path: string, body: unknown, type = "application/json") =>
  fetch(SITE + path, {
    method: "POST",
    headers: { "content-type": type },
    body: JSON.stringify(body),
  });

async function market(isBuy: boolean, amountIn: bigint) {
  const quote = quoteExactIn(isBuy, amountIn, reservesOf(await pool()), feeBps(config))!;
  const refund = await refundOf(quote.fee);
  const before = await balance(msw);
  const bytes = await run(await client.swap(me, msw, isBuy, quote, 0n, config, msw));
  const gain = (await balance(msw)) - before - (isBuy ? quote.token : -quote.token);
  close(gain, refund);
  console.log({ side: isBuy ? "buy" : "sell", ...quote, refund: gain, bytes });
}

try {
  await until("mock of Jupiter is ready", isUp(MOCK));
  // The second run finds everything done.
  for (let i = 0; i < 2; i++) {
    const code = await new Promise((r) => launch("scripts/referral.ts").on("exit", r));
    assert.equal(code, 0);
  }
  services.push(launch("services/api.ts", { PORT: "8799" }));
  await until("server is ready", isUp(`${SITE}/api/info`));
  await market(true, 5n * ONE_SOL);
  await market(false, 100n * MSW_UNIT);

  // --- Jupiter's widget: a swap that also pays into the referral account
  const info: SiteInfo = await get("/info");
  const referral = (await findReferral(connection, admin.publicKey))!;
  assert.equal(info.widget?.referralAccount, referral.address.toBase58());
  assert.deepEqual([info.widget.feeBps, referral.shareBps, info.network], [50, 8_000, "localnet"]);
  const [orbit] = await client.tokens([new PublicKey(info.tokens[0]!.mint)]);
  assert(orbit);
  const feeSol = feeAccount(referral.address, SOL);
  const feeOrbit = feeAccount(referral.address, orbit);
  const throughWidget = async (from: Token, to: Token, amount: bigint, fee: TransactionInstruction[]) => {
    const query = new URLSearchParams({
      inputMint: from.mint.toBase58(),
      outputMint: to.mint.toBase58(),
      amount: String(amount),
      taker: me.toBase58(),
      slippageBps: "50",
    });
    const answer = await (await fetch(`${MOCK}/swap/v2/build?${query}`)).json();
    const before = await balance(to);
    await run([...toRoute(parseQuote(answer), me).instructions, ...fee]);
    return (await balance(to)) - before;
  };
  const inSol = 10_000_000n;
  const orbits = await throughWidget(SOL, orbit, 2n * ONE_SOL - inSol, [
    SystemProgram.transfer({ fromPubkey: me, toPubkey: feeSol, lamports: inSol }),
    createSyncNativeInstruction(feeSol),
  ]);
  const inOrbit = orbits / 200n;
  await throughWidget(orbit, SOL, orbits / 2n, [
    createTransferCheckedInstruction(
      ata(me, orbit),
      orbit.mint,
      feeOrbit,
      me,
      inOrbit,
      orbit.decimals,
      [],
      orbit.program,
    ),
  ]);
  const paid = async () => BigInt((await get(`/refunds?trader=${me.toBase58()}`)).total);
  await until("server knows the fees of the widget", async () => (await paid()) > inSol);
  const total = await paid();
  close(total, 2n * inSol, 15n);

  // The refund: signed by the operator, sent by the trader, and only once.
  const claim = () => post("/api/refunds/claim", { trader: me.toBase58() });
  const { transaction } = await (await claim()).json();
  const tx = Transaction.from(Buffer.from(transaction, "base64"));
  const expected = await refundOf(total);
  const mswBefore = await balance(msw);
  tx.partialSign(user);
  await connection.confirmTransaction(await connection.sendRawTransaction(tx.serialize()));
  close((await balance(msw)) - mswBefore, expected);
  assert.equal(await client.refundedFees(me), total);
  assert.equal((await claim()).status, 409);

  // The keeper brings 80% of all fees to the owner, as SOL.
  const before = BigInt(await connection.getBalance(feeWallet));
  services.push(launch("services/keeper.ts"));
  await until("fees reach the owner as SOL", async () => {
    const left = await Promise.all([feeSol, feeOrbit].map((a) => client.tokenBalance(a)));
    return left.every((n) => n === 0n);
  });
  await until("the swapped part has arrived", async () => {
    return BigInt(await connection.getBalance(feeWallet)) > before + (inSol * 9n) / 10n;
  });
  const received = BigInt(await connection.getBalance(feeWallet)) - before;
  close(received, (total * 8n) / 10n, 20n);
  console.log({ paid: total, received });

  // --- orders
  // One that is good right away, one that has to wait and is cancelled.
  const price = spotPrice(reservesOf(await pool()));
  const mswHeld = await balance(msw);
  const minimum = lamportsToTokens(ONE_SOL, (price * 101n) / 100n);
  await run(await client.placeOrder(me, msw, true, ONE_SOL, minimum, 0n, msw));
  await run(await client.placeOrder(me, msw, true, ONE_SOL, minimum * 2n, 0n, msw));
  await until("keeper executes an order", async () => (await client.orders(me)).length === 1);
  assert((await balance(msw)) >= mswHeld + minimum);
  const solBefore = await balance(SOL);
  await run(await client.cancelOrder((await client.orders(me))[0]!, msw));
  assert((await balance(SOL)) > solBefore + ONE_SOL);

  // Tokens without a pool: the keeper delivers through Jupiter.
  const place = async (isBuy: boolean, amount: bigint, min: bigint) =>
    run(await client.placeOrder(me, orbit, isBuy, amount, min, 0n, msw, false));
  const held = [await balance(orbit), await balance(msw)] as const;
  await place(true, ONE_SOL, (orbits * 49n) / 100n);
  await place(true, ONE_SOL, orbits); // far below the market: stays open
  await until("keeper fills a purchase", async () => (await client.orders(me)).length === 1);
  assert((await balance(orbit)) >= held[0] + (orbits * 49n) / 100n);
  // 0.1% of the order comes back at once.
  close((await balance(msw)) - held[1], await refundOf(ONE_SOL / 1_000n), 20n);
  await place(false, orbits / 4n, (ONE_SOL * 48n) / 100n);
  await until("keeper fills a sale", async () => (await client.orders(me)).length === 1);
  await run(await client.cancelOrder((await client.orders(me))[0]!, orbit));

  // --- staking: the rewards of collected fees arrive little by little
  await run(await client.stake(me, msw, 5n * MSW_UNIT));
  await run(await client.collectProtocolFees(me, msw.mint, 1n << 60n, config));
  await until("staking earns SOL", async () => {
    return claimable((await client.stakePool())!, (await client.stakeOf(me))!) > 0n;
  });
  const mswStaked = await balance(msw);
  const reward = await send(connection, user, await client.unstake(me, msw, 0n));
  // Look at the vault in this transaction only: the reward of a few seconds is less than the
  // network fee, and the keeper keeps paying into the vault.
  const { meta, transaction: sent } = (await connection.getTransaction(reward, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  }))!;
  const vault = sent.message.staticAccountKeys.findIndex((k) => k.equals(STAKE_REWARDS));
  assert(meta!.postBalances[vault]! < meta!.preBalances[vault]!);
  await run(await client.unstake(me, msw, 5n * MSW_UNIT));
  assert.equal(await balance(msw), mswStaked + 5n * MSW_UNIT);

  // --- history
  const address = (await pool()).address.toBase58();
  type Trade = { pool: string; kind: string; isBuy: boolean; sol: string; tokens: string; price: number };
  // The mock routes through pools of the program, which are indexed on top.
  const known = (t: { pool: string }) => [address, orbit.mint.toBase58()].includes(t.pool);
  const mine = async (): Promise<Trade[]> =>
    (await get(`/trades?trader=${me.toBase58()}`)).filter(known);
  await until("server has all trades", async () => (await mine()).length === 7);
  const trades = await mine();
  const count = (kind: string) => trades.filter((t) => t.kind === kind).length;
  assert.deepEqual([count("swap"), count("widget"), count("limitOrder")], [2, 2, 3]);
  const first = trades.findLast((t) => t.pool === orbit.mint.toBase58())!;
  assert.deepEqual([first.kind, first.isBuy, BigInt(first.tokens)], ["widget", true, orbits]);
  close(BigInt(first.sol), 2n * ONE_SOL);
  const results: TradeResult[] = (await get(`/results?owner=${me.toBase58()}`)).filter(known);
  assert.equal(results.length, 3);

  const candles = await get(`/candles?pool=${address}&interval=60`);
  const spot = Number(tokensToLamports(MSW_UNIT, spotPrice(reservesOf(await pool())))) / 1e9;
  assert(Math.abs(candles.at(-1).close / spot - 1) < 1e-4);
  assert(candles.every((c: any, i: number) => i === 0 || c.time === candles[i - 1].time + 60));
  assert((await get("/stats"))[address].volume > Number(6n * ONE_SOL));
  await until("prices from Jupiter", async () => {
    const stats = (await get("/external/stats"))[orbit.mint.toBase58()];
    return stats && Math.abs(stats.price / first.price - 1) < 0.02;
  });
  const chart = await get(`/external/candles?mint=${orbit.mint.toBase58()}&interval=60`);
  assert(Math.abs(chart.at(-1).close / first.price - 1) < 0.02);

  // --- the way to Solana is open for this app only
  const rpc = async (method: string, params: unknown[], type?: string) =>
    (await post("/rpc", { jsonrpc: "2.0", id: 7, method, params }, type)).status;
  assert.equal(await rpc("getBalance", [me.toBase58()]), 200);
  assert.equal(await rpc("getProgramAccounts", [PROGRAM_ID.toBase58()]), 200);
  assert.equal(await rpc("getProgramAccounts", [SystemProgram.programId.toBase58()]), 403);
  assert.equal(await rpc("getBlock", [1]), 403);
  assert.equal(await rpc("toString", []), 403);
  assert.equal(await rpc("getBalance", [me.toBase58()], "text/plain"), 415);
  assert.equal(await rpc("getBalance", ["x".repeat(20_000)]), 413);
  assert.equal((await fetch(`${SITE}/..%2f..%2fpackage.json`)).status, 404);
  console.log("e2e ok");
} finally {
  for (const service of services) service.kill();
}
