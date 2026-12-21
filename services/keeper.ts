// Executes limit and stop orders, take profits, stop losses and liquidations. Anyone can
// run a keeper; it earns the prepaid tip and a liquidation bonus.
//   RPC_URL=... WALLET=keeper.json npm run keeper
import { NATIVE_MINT } from "@solana/spl-token";
import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { quoteExactIn, spotPrice } from "../app/src/lib/math.ts";
import {
  MoonSwapClient,
  big,
  describeError,
  feeBps,
  isTriggered,
  reservesOf,
  viewPosition,
  type Token,
} from "../app/src/lib/moonswap.ts";
import { connect, loadWallet, send } from "../scripts/common.ts";

const POLL_MS = 2_000;
/** Protocol fees above this are sent to stakers and treasury, at most once an hour. */
const COLLECT_ABOVE_LAMPORTS = 50_000_000n;
const COLLECT_MS = 3_600_000;
/** After a failure (usually another keeper was faster) wait before trying again. */
const RETRY_MS = 15_000;

const connection = await connect();
const wallet = loadWallet();
const client = new MoonSwapClient(connection);
const tokens = new Map<string, Token>();
const retryAt = new Map<string, number>();
const collectAt = new Map<string, number>();

async function token(mint: PublicKey): Promise<Token> {
  const key = mint.toBase58();
  if (!tokens.has(key)) tokens.set(key, (await client.tokens([mint]))[0]!);
  return tokens.get(key)!;
}

async function attempt(
  what: string,
  address: PublicKey,
  build: () => Promise<TransactionInstruction[]>,
) {
  const key = address.toBase58();
  if ((retryAt.get(key) ?? 0) > Date.now()) return;
  try {
    console.log(`${what} ${key}: ${await send(connection, wallet, await build())}`);
  } catch (error) {
    retryAt.set(key, Date.now() + RETRY_MS);
    console.warn(`${what} ${key} not executed: ${describeError(error)}`);
  }
}

async function run() {
  const [config, pools, lendPools, orders, positions] = await Promise.all([
    client.config(),
    client.pools(),
    client.lendPools(),
    client.orders(),
    client.positions(),
  ]);
  if (!config) return;
  const msw = await token(config.mswMint);
  const poolOf = (address: PublicKey) => pools.find((p) => p.address.equals(address))!;
  /** The on-chain average as it will be once the next transaction updates it. */
  const averageOf = (address: PublicKey) => {
    const { state } = poolOf(address);
    const spot = spotPrice(reservesOf(poolOf(address)));
    const old = big(state.fastPrice[0]);
    const elapsed = Math.floor(Date.now() / 1000) - state.lastUpdate.toNumber();
    const weight = BigInt(Math.min(60, Math.max(0, elapsed)));
    return old + ((spot - old) * weight) / 60n;
  };

  // Liquidations first: they protect the lenders.
  for (const position of positions) {
    const pool = poolOf(position.state.pool);
    const borrowed = position.state.isLong ? NATIVE_MINT : pool.state.tokenMint;
    const lend = lendPools.find((l) => l.state.mint.equals(borrowed))!;
    const average = averageOf(pool.address);
    const liquidate = viewPosition(position, pool, lend, config, average).isLiquidatable;
    if (!liquidate && !isTriggered(position, average)) continue;
    await attempt(liquidate ? "Liquidation" : "TP/SL", position.address, async () =>
      client.closePosition(
        wallet.publicKey,
        position,
        await token(pool.state.tokenMint),
        0n,
        config,
        msw,
      ),
    );
  }

  for (const { address, state } of pools) {
    const key = address.toBase58();
    if (big(state.protocolFees) < COLLECT_ABOVE_LAMPORTS || (collectAt.get(key) ?? 0) > Date.now())
      continue;
    collectAt.set(key, Date.now() + COLLECT_MS);
    await attempt("Fees of pool", address, () =>
      client.collectProtocolFees(wallet.publicKey, state.tokenMint, config.params.treasury),
    );
  }

  for (const order of orders) {
    const { state } = order;
    const pool = poolOf(state.pool);
    const stop = big(state.stopPrice);
    const average = averageOf(pool.address);
    if (stop > 0n && (state.isBuy ? average < stop : average > stop)) continue;
    const quote = quoteExactIn(state.isBuy, big(state.amountIn), reservesOf(pool), feeBps(config));
    const output = quote && (state.isBuy ? quote.token : quote.sol);
    if (!output || output < big(state.minAmountOut)) continue;
    await attempt("Order", order.address, async () =>
      client.executeOrder(
        wallet.publicKey,
        order,
        await token(pool.state.tokenMint),
        config,
        msw,
      ),
    );
  }
}

console.log(`Keeper ${wallet.publicKey.toBase58()} is running`);
for (;;) {
  try {
    await run();
  } catch (error) {
    console.error("Round failed:", String(error));
  }
  await new Promise((r) => setTimeout(r, POLL_MS));
}
