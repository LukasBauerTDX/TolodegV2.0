// End-to-end check of the TypeScript client against a local validator:
//   npm run localnet    (first terminal)
//   TWAP_WINDOW=60 npm run setup && npm run test:e2e
import { NATIVE_MINT, createMint, mintTo, getOrCreateAssociatedTokenAccount } from "@solana/spl-token";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import assert from "node:assert/strict";
import {
  CONFIG,
  MoonSwapClient,
  REWARD_VAULT,
  estimateReward,
  feesOf,
  findRoute,
  lpMintAddress,
  type Token,
} from "../app/src/lib/moonswap.ts";
import { RPC_URL, connect, loadWallet, send } from "./common.ts";

if (!/127\.0\.0\.1|localhost/.test(RPC_URL)) throw new Error("Nur für das lokale Netz gedacht");
const connection = await connect();
const admin = loadWallet();
const client = new MoonSwapClient(connection);
const config = (await client.config())!;
const SOL = BigInt(LAMPORTS_PER_SOL);

// Two test tokens, each with a rewarded SOL pool.
const tokens: Token[] = [];
for (let i = 0; i < 2; i++) {
  const mint = await createMint(connection, admin, admin.publicKey, null, 6);
  const account = await getOrCreateAssociatedTokenAccount(connection, admin, mint, admin.publicKey);
  await mintTo(connection, admin, mint, account.address, admin, 1_000_000_000_000n);
  const [token, sol] = await client.tokens([mint, NATIVE_MINT]);
  assert(token && sol);
  await send(connection, admin, await client.createPool(admin.publicKey, token, sol));
  await send(
    connection,
    admin,
    await client.addLiquidity(admin.publicKey, token, sol, 100_000_000_000n, 100n * SOL, [0n, 0n], 0n),
  );
  const pool = (await client.pool(mint, NATIVE_MINT))!;
  await send(connection, admin, [
    await client.program.methods
      .setPoolRewards(true)
      .accountsStrict({ admin: admin.publicKey, config: CONFIG, pool: pool.address })
      .instruction(),
  ]);
  tokens.push(token);
}
const [msw, sol] = await client.tokens([config.mswMint, NATIVE_MINT]);
assert(msw && sol);
assert.equal(msw.symbol, "MSW");
assert.equal(msw.name, "MoonSwap");

// A user that has never touched MoonSwap and only owns SOL.
const user = Keypair.generate();
await send(connection, admin, [
  SystemProgram.transfer({
    fromPubkey: admin.publicKey,
    toPubkey: user.publicKey,
    lamports: 10n * SOL,
  }),
]);

// Rewards need one full price window.
for (let i = 0; ; i++) {
  const reference = (await client.pool(msw.mint, NATIVE_MINT))!;
  const window = config.params.twapWindowSecs.toNumber();
  const slot = await connection.getSlot("confirmed");
  const now = (await connection.getBlockTime(slot))!;
  const { twapA, windowStart } = reference.state.oracle;
  if (!twapA.isZero() || now - windowStart.toNumber() > window + 2) break;
  if (i === 0) console.log(`warte auf das Preisfenster (${window} s) ...`);
  await new Promise((r) => setTimeout(r, 2_000));
}

async function trade(tokenIn: Token, tokenOut: Token, amountIn: bigint) {
  const pools = await client.pools();
  const current = (await client.config())!;
  const route = findRoute(pools, tokenIn.mint, tokenOut.mint, amountIn, feesOf(current));
  assert(route, "no route");
  const vault = await client.tokenBalance(REWARD_VAULT);
  const expected = estimateReward(route, pools, current, vault);
  const before = await client.balance(user.publicKey, tokenOut);
  const mswBefore = await client.balance(user.publicKey, msw!);
  const ixs = await client.swap(
    user.publicKey, route, tokenIn, tokenOut, route.amountOut, current, pools, msw!,
  );
  const tx = new Transaction().add(...ixs);
  tx.feePayer = user.publicKey;
  tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
  const size = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length;
  const signature = await send(connection, user, ixs);
  const received = (await client.balance(user.publicKey, tokenOut)) - before;
  const reward = (await client.balance(user.publicKey, msw!)) - mswBefore;
  const fee = (await connection.getTransaction(signature, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  }))!.meta!.fee;
  console.log({
    trade: `${tokenIn.symbol} -> ${tokenOut.symbol}`,
    hops: route.pools.length,
    quoted: route.amountOut,
    received,
    reward,
    expected,
    fee,
    txBytes: size,
  });
  return { route, received, reward, expected };
}

const close = (a: bigint, b: bigint) => {
  const diff = a > b ? a - b : b - a;
  assert(b > 0n && diff * 1_000n <= b, `${a} is not close to ${b}`);
};

const [t1, t2] = tokens as [Token, Token];
const buy = await trade(sol, t1, SOL);
assert.equal(buy.received, buy.route.amountOut, "quote must match the chain exactly");
close(buy.reward, buy.expected);

const hop = await trade(t1, t2, buy.received);
assert.equal(hop.route.pools.length, 2);
assert.equal(hop.received, hop.route.amountOut);
close(hop.reward, hop.expected);

await trade(t2, sol, hop.received);

// Withdraw everything that was deposited.
const pool = (await client.pool(t1.mint, NATIVE_MINT))!;
const lp: Pick<Token, "mint" | "program"> = {
  mint: lpMintAddress(pool.address),
  program: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
};
const shares = await client.balance(admin.publicKey, lp);
await send(connection, admin, await client.removeLiquidity(admin.publicKey, t1, sol, shares, 1n, 1n));
assert.equal(await client.balance(admin.publicKey, lp), 0n);
await send(
  connection,
  admin,
  await client.collectProtocolFees(admin.publicKey, t1, sol, config.params.treasury),
);
console.log("e2e ok");
