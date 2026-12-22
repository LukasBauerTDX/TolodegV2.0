// Executes limit and stop orders, take profits, stop losses and liquidations. Anyone can
// run a keeper; it earns the prepaid tip and a liquidation bonus.
//   RPC_URL=... WALLET=keeper.json ZEROEX_API_KEY=... npm run keeper
//
// With a 0x key it also fills limit orders through 0x. That needs SOL in the wallet: the
// value of an order is advanced and comes back within the same transaction.
import { NATIVE_MINT } from "@solana/spl-token";
import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { quoteExactIn, spotPrice } from "../app/src/lib/math.ts";
import {
  MoonSwapClient,
  big,
  describeError,
  feeBps,
  feeOf,
  isTriggered,
  reservesOf,
  viewPosition,
  type ConfigState,
  type Order,
  type Token,
} from "../app/src/lib/moonswap.ts";
import { loadLookupTables, routeInstructions } from "../app/src/lib/zeroex.ts";
import { connect, loadWallet, send, sendVersioned } from "../scripts/common.ts";
import { deployment } from "../scripts/deployment.ts";
import { HttpError } from "./http.ts";
import * as zeroex from "./zeroex.ts";

const POLL_MS = 2_000;
/** Protocol fees above this are sent to stakers and treasury, at most once an hour. */
const COLLECT_ABOVE_LAMPORTS = 50_000_000n;
const COLLECT_MS = 3_600_000;
/** After a failure (usually another keeper was faster) wait before trying again. */
const RETRY_MS = 15_000;
/** How often 0x is asked about the same order, and about how many orders per round. */
const QUOTE_MS = 15_000;
const QUOTES_PER_ROUND = 3;
const QUOTE_SLIPPAGE = "30";
/** Stays in the wallet when an order is advanced. */
const RESERVE_LAMPORTS = 50_000_000n;

const connection = await connect();
const wallet = loadWallet();
const client = new MoonSwapClient(connection);
const tokens = new Map<string, Token>();
const retryAt = new Map<string, number>();
const collectAt = new Map<string, number>();
const quoteAt = new Map<string, number>();
const lookupTable =
  process.env.LOOKUP_TABLE ?? deployment(await connection.getGenesisHash()).lookupTable;

async function token(mint: PublicKey): Promise<Token> {
  const key = mint.toBase58();
  if (!tokens.has(key)) tokens.set(key, (await client.tokens([mint]))[0]!);
  return tokens.get(key)!;
}

async function attempt(
  what: string,
  address: PublicKey,
  build: () => Promise<TransactionInstruction[]>,
  lookupTables?: string[],
) {
  const key = address.toBase58();
  if ((retryAt.get(key) ?? 0) > Date.now()) return;
  try {
    const ixs = await build();
    const signature = lookupTables
      ? await sendVersioned(connection, wallet, ixs, await loadLookupTables(connection, lookupTables))
      : await send(connection, wallet, ixs);
    console.log(`${what} ${key}: ${signature}`);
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
  // Pools and positions always exist together; orders can do without a pool.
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
    if (!state.pool) continue;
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

  if (zeroex.isEnabled) await fillThroughZeroEx(orders, config, msw);
}

/** Asks 0x for limit orders, the longest waiting first. */
async function fillThroughZeroEx(orders: Order[], config: ConfigState, msw: Token) {
  const lastAsked = (o: Order) => quoteAt.get(o.address.toBase58()) ?? 0;
  const due = orders
    .filter((o) => o.state.stopPrice.isZero() && lastAsked(o) + QUOTE_MS < Date.now())
    .sort((a, b) => lastAsked(a) - lastAsked(b))
    .slice(0, QUOTES_PER_ROUND);
  for (const order of due) {
    quoteAt.set(order.address.toBase58(), Date.now());
    const { state } = order;
    const [amountIn, minimum] = [big(state.amountIn), big(state.minAmountOut)];
    const [sol, mint] = [NATIVE_MINT.toBase58(), state.tokenMint.toBase58()];
    try {
      const quote = await zeroex.quote({
        sell: state.isBuy ? sol : mint,
        buy: state.isBuy ? mint : sol,
        amount: String(state.isBuy ? amountIn - feeOf(amountIn, config) : amountIn),
        taker: wallet.publicKey.toBase58(),
        slippage: QUOTE_SLIPPAGE,
        use: "fill",
      });
      // Deliver only what the route guarantees, so that a fill never costs the keeper.
      const guaranteed = BigInt(quote.minAmountOut);
      const output = state.isBuy ? guaranteed : guaranteed - feeOf(guaranteed, config);
      if (output < minimum) continue;
      const needed = state.isBuy ? amountIn : guaranteed;
      const balance = BigInt(await connection.getBalance(wallet.publicKey));
      if (balance < needed + RESERVE_LAMPORTS) {
        console.warn(`Order ${order.address.toBase58()}: not enough SOL to advance it`);
        continue;
      }
      await attempt(
        "Order through 0x",
        order.address,
        async () =>
          client.fillOrder(
            wallet.publicKey,
            order,
            await token(state.tokenMint),
            output,
            routeInstructions(quote, wallet.publicKey),
            config,
            msw,
          ),
        [...quote.lookupTables, ...(lookupTable ? [lookupTable] : [])],
      );
    } catch (error) {
      // Tokens 0x does not know are nothing special here.
      if (!(error instanceof HttpError && error.status === 404)) console.warn(`0x: ${String(error)}`);
    }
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
