// Executes limit and stop orders and sends all fees to their owner. Anyone can run a keeper;
// it earns the prepaid tips.
//   RPC_URL=... WALLET=operator.json npm run keeper
//   FEE_WALLET         receives the fees of Jupiter's widget in SOL
//   COLLECT_ABOVE_SOL  smaller amounts wait, default 0.02
//
// Limit orders are filled through Jupiter. That needs SOL in the wallet: the value of an order
// is advanced and comes back within the same transaction.
import { NATIVE_MINT } from "@solana/spl-token";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { quoteExactIn, spotPrice } from "../app/src/lib/math.ts";
import {
  MoonSwapClient,
  big,
  describeError,
  feeOf,
  limitFeeBps,
  limitPrice,
  reservesOf,
  type ConfigState,
  type Order,
  type Pool,
  type Token,
} from "../app/src/lib/moonswap.ts";
import { loadLookupTables, toRoute } from "../app/src/lib/jupiter.ts";
import { connect, loadWallet, send, sendVersioned } from "../scripts/common.ts";
import { deployment } from "../scripts/deployment.ts";
import { Collector } from "./collect.ts";
import * as external from "./external.ts";
import { HttpError } from "./http.ts";
import * as jupiter from "./jupiter.ts";
import { findReferral } from "./referral.ts";

/** Free RPC servers limit requests, so mainnet should not be asked more often. */
const POLL_MS = Number(process.env.KEEPER_MS ?? 5_000);
/** Fees of the MSW pool above this are sent to stakers and treasury. */
const COLLECT_ABOVE_LAMPORTS = 20_000_000n;
/** How often fees are looked at. */
const COLLECT_MS = 3_600_000;
/** After a failure (usually another keeper was faster) wait before trying again. */
const RETRY_MS = 15_000;
/** How often Jupiter is asked about the same order, and about how many orders per round. */
const QUOTE_MS = 15_000;
const QUOTES_PER_ROUND = 1;
/** Orders further away from the market price than this can wait. */
const NEAR = 0.01;
const QUOTE_SLIPPAGE = "30";
/** Stays in the wallet when an order is advanced. */
const RESERVE_LAMPORTS = 50_000_000n;

const connection = await connect();
const wallet = loadWallet();
const client = new MoonSwapClient(connection);
const tokens = new Map<string, Token>();
const retryAt = new Map<string, number>();
let collectPoolAt = 0;
let collectWidgetAt = 0;
const quoteAt = new Map<string, number>();
const genesis = await connection.getGenesisHash();
const lookupTable = process.env.LOOKUP_TABLE || deployment(genesis).lookupTable;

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

/** Orders and fees of the program; nothing to do before it is deployed and set up. */
async function run() {
  const config = await client.config();
  if (!config) return;
  const [pool, orders, msw] = await Promise.all([
    client.pool(config.mswMint),
    client.orders(),
    token(config.mswMint),
  ]);
  if (pool) {
    await collectPoolFees(pool, config);
    await executeInPool(pool, orders, config, msw);
  }
  if (jupiter.isEnabledOn(genesis)) await fillThroughJupiter(orders, config, msw);
}

async function collectPoolFees({ address, state }: Pool, config: ConfigState) {
  const fees = big(state.protocolFees);
  if (fees < COLLECT_ABOVE_LAMPORTS || collectPoolAt > Date.now()) return;
  collectPoolAt = Date.now() + COLLECT_MS;
  const spare = BigInt(await connection.getBalance(wallet.publicKey)) - RESERVE_LAMPORTS;
  if (spare <= 0n) return console.warn("Not enough SOL to collect the fees of the pool");
  await attempt("Fees of pool", address, () =>
    client.collectProtocolFees(wallet.publicKey, state.tokenMint, fees < spare ? fees : spare, config),
  );
}

/** Limit and stop orders for MSW. */
async function executeInPool(pool: Pool, orders: Order[], config: ConfigState, msw: Token) {
  const spot = spotPrice(reservesOf(pool));
  const old = big(pool.state.fastPrice[0]);
  const elapsed = Math.floor(Date.now() / 1000) - pool.state.lastUpdate.toNumber();
  const weight = BigInt(Math.min(60, Math.max(0, elapsed)));
  /** The on-chain average as it will be once the next transaction updates it. */
  const average = old + ((spot - old) * weight) / 60n;
  for (const order of orders) {
    const { state } = order;
    if (!state.pool?.equals(pool.address)) continue;
    const stop = big(state.stopPrice);
    if (stop > 0n && (state.isBuy ? average < stop : average > stop)) continue;
    const quote = quoteExactIn(state.isBuy, big(state.amountIn), reservesOf(pool), limitFeeBps(config));
    const output = quote && (state.isBuy ? quote.token : quote.sol);
    if (!output || output < big(state.minAmountOut)) continue;
    await attempt("Order", order.address, () =>
      client.executeOrder(wallet.publicKey, order, msw, config, msw),
    );
  }
}

/** Asks Jupiter for limit orders near the market price, the longest waiting first. */
async function fillThroughJupiter(orders: Order[], config: ConfigState, msw: Token) {
  const bps = limitFeeBps(config);
  const lastAsked = (o: Order) => quoteAt.get(o.address.toBase58()) ?? 0;
  // Orders for the pool of MSW are none of Jupiter's business.
  const open = orders.filter((o) => o.state.stopPrice.isZero() && !o.state.pool);
  if (open.length === 0) return;
  // One request tells the prices of all tokens; only what is close is worth another one.
  const prices = await jupiter.pricesInSol([
    ...new Set(open.map((o) => o.state.tokenMint.toBase58())),
  ]);
  const isClose = (o: Order) => {
    const market = prices[o.state.tokenMint.toBase58()];
    if (!market) return true;
    const distance = Number(limitPrice(o)) / 2 ** 64 / market - 1;
    return o.state.isBuy ? distance > -NEAR : distance < NEAR;
  };
  const due = open
    .filter((o) => lastAsked(o) + QUOTE_MS < Date.now() && isClose(o))
    .sort((a, b) => lastAsked(a) - lastAsked(b))
    .slice(0, QUOTES_PER_ROUND);
  for (const order of due) {
    quoteAt.set(order.address.toBase58(), Date.now());
    const { state } = order;
    const [amountIn, minimum] = [big(state.amountIn), big(state.minAmountOut)];
    const [sol, mint] = [NATIVE_MINT.toBase58(), state.tokenMint.toBase58()];
    try {
      const quote = await jupiter.quote({
        sell: state.isBuy ? sol : mint,
        buy: state.isBuy ? mint : sol,
        amount: String(state.isBuy ? amountIn - feeOf(amountIn, bps) : amountIn),
        taker: wallet.publicKey.toBase58(),
        slippage: QUOTE_SLIPPAGE,
      });
      // Deliver only what the route guarantees, so that a fill never costs the keeper.
      const guaranteed = BigInt(quote.minAmountOut);
      const output = state.isBuy ? guaranteed : guaranteed - feeOf(guaranteed, bps);
      if (output < minimum) continue;
      const needed = state.isBuy ? amountIn : guaranteed;
      const balance = BigInt(await connection.getBalance(wallet.publicKey));
      if (balance < needed + RESERVE_LAMPORTS) {
        console.warn(`Order ${order.address.toBase58()}: not enough SOL to advance it`);
        continue;
      }
      await attempt(
        "Order through Jupiter",
        order.address,
        async () =>
          client.fillOrder(
            wallet.publicKey,
            order,
            await token(state.tokenMint),
            output,
            toRoute(quote, wallet.publicKey),
            config,
            msw,
          ),
        [...quote.lookupTables, ...(lookupTable ? [lookupTable] : [])],
      );
    } catch (error) {
      // Tokens Jupiter does not know are nothing special here.
      if (!(error instanceof HttpError && error.status === 404)) console.warn(`Jupiter: ${String(error)}`);
    }
  }
}

/** Sends the fees of Jupiter's widget to FEE_WALLET. */
async function createCollector() {
  const target = process.env.FEE_WALLET;
  const referral = jupiter.isEnabledOn(genesis)
    ? await findReferral(connection, wallet.publicKey)
    : null;
  if (!target || !referral) {
    console.warn("Fees of Jupiter's widget are not collected: that needs FEE_WALLET and npm run referral");
    return null;
  }
  const listed = await client.tokens(external.tokens().map((t) => new PublicKey(t.mint)));
  return new Collector(connection, wallet, referral, new PublicKey(target), listed);
}

const collector = await createCollector();
console.log(`Keeper ${wallet.publicKey.toBase58()} is running`);
for (;;) {
  try {
    await run();
    if (collector && collectWidgetAt < Date.now()) {
      collectWidgetAt = Date.now() + COLLECT_MS;
      await collector.run();
    }
  } catch (error) {
    console.error("Round failed:", String(error));
  }
  await new Promise((r) => setTimeout(r, POLL_MS));
}
