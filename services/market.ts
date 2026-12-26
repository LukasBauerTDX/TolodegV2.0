// Reads all trades from the blockchain into the database and answers questions about them.
import { BorshCoder, EventParser, type Idl } from "@anchor-lang/core";
import { NATIVE_MINT } from "@solana/spl-token";
import type {
  ConfirmedSignatureInfo,
  PublicKey,
  VersionedTransactionResponse,
} from "@solana/web3.js";
import idl from "../app/src/idl/moonswap.json" with { type: "json" };
import type { Candle, MarketStats, TradeResult, TradeRow } from "../app/src/lib/api.ts";
import { PROGRAM_ID } from "../app/src/lib/moonswap.ts";
import { connection, db } from "./db.ts";
import { pricesInSol } from "./jupiter.ts";
import { WIDGET_FEE_BPS } from "./referral.ts";

/** Free RPC servers limit requests, so mainnet should not be asked more often. */
const POLL_MS = Number(process.env.INDEX_MS ?? 5_000);
const PARALLEL_REQUESTS = 5;
const MAX_CANDLES = 1_000;
const DAY = 86_400;
const WSOL = NATIVE_MINT.toBase58();

const parser = new EventParser(PROGRAM_ID, new BorshCoder(idl as Idl));

db.exec(`
  CREATE TABLE IF NOT EXISTS trades (
    id INTEGER PRIMARY KEY,
    signature TEXT NOT NULL,
    event INTEGER NOT NULL,
    pool TEXT NOT NULL,
    trader TEXT NOT NULL,
    kind TEXT NOT NULL,
    is_buy INTEGER NOT NULL,
    sol TEXT NOT NULL,
    tokens TEXT NOT NULL,
    price REAL NOT NULL,
    time INTEGER NOT NULL,
    UNIQUE (signature, event)
  );
  CREATE INDEX IF NOT EXISTS trades_by_pool ON trades (pool, time);
  CREATE INDEX IF NOT EXISTS trades_by_trader ON trades (trader);
  CREATE TABLE IF NOT EXISTS widget_fees (
    signature TEXT PRIMARY KEY,
    trader TEXT NOT NULL,
    lamports TEXT NOT NULL,
    time INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS fees_by_trader ON widget_fees (trader);
  CREATE TABLE IF NOT EXISTS cursors (address TEXT PRIMARY KEY, signature TEXT NOT NULL);
`);
const insertTrade = db.prepare(
  `INSERT OR IGNORE INTO trades
     (signature, event, pool, trader, kind, is_buy, sol, tokens, price, time)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
);
const insertFee = db.prepare("INSERT OR IGNORE INTO widget_fees VALUES (?, ?, ?, ?)");
const readFees = db.prepare("SELECT lamports FROM widget_fees WHERE trader = ?");
const saveCursor = db.prepare("INSERT OR REPLACE INTO cursors VALUES (?, ?)");
const readCursor = db.prepare("SELECT signature FROM cursors WHERE address = ?");

/** Everything after the cursor, oldest first. */
async function newSignatures(address: PublicKey, until?: string): Promise<ConfirmedSignatureInfo[]> {
  const all: ConfirmedSignatureInfo[] = [];
  for (;;) {
    const before = all.at(-1)?.signature;
    const page = await connection.getSignaturesForAddress(address, { until, before });
    all.push(...page);
    if (page.length < 1_000) return all.reverse();
  }
}

type Store = (signature: string, tx: VersionedTransactionResponse) => void | Promise<void>;

/** Hands every new transaction with `address` to `store`, oldest first. */
async function index(address: PublicKey, store: Store) {
  const key = address.toBase58();
  const cursor = readCursor.get(key)?.signature as string | undefined;
  const signatures = await newSignatures(address, cursor);
  for (let i = 0; i < signatures.length; i += PARALLEL_REQUESTS) {
    const batch = signatures.slice(i, i + PARALLEL_REQUESTS);
    const transactions = await Promise.all(
      batch.map(({ signature, err }) =>
        err
          ? "failed"
          : connection.getTransaction(signature, {
              commitment: "confirmed",
              maxSupportedTransactionVersion: 0,
            }),
      ),
    );
    for (const [j, tx] of transactions.entries()) {
      // Not available on this node yet: stop here and continue next time, so that no
      // trade is skipped.
      if (!tx) return;
      const { signature } = batch[j]!;
      if (tx !== "failed") await store(signature, tx);
      saveCursor.run(key, signature);
    }
  }
}

function storeTrades(signature: string, tx: VersionedTransactionResponse) {
  let n = 0;
  for (const { name, data } of parser.parseLogs(tx.meta?.logMessages ?? [])) {
    if (name !== "Trade") continue;
    // Orders filled with outside liquidity have no pool and hence no reserves.
    const [sol, tokens] = data.reserve_token.isZero()
      ? [data.sol_amount, data.token_amount]
      : [data.reserve_sol, data.reserve_token];
    insertTrade.run(
      signature,
      n++,
      data.pool.toBase58(),
      data.trader.toBase58(),
      // The JSON IDL uses names in PascalCase.
      Object.keys(data.kind)[0]!.replace(/^./, (c) => c.toLowerCase()),
      data.is_buy ? 1 : 0,
      data.sol_amount.toString(),
      data.token_amount.toString(),
      Number(sol) / Number(tokens),
      data.timestamp.toNumber(),
    );
  }
}

/** Swaps made with Jupiter's widget; they pay their fee into `account`. */
const storeWidgetSwap =
  (account: PublicKey): Store =>
  async (signature, tx) => {
    const swap = readSwap(tx, account.toBase58());
    if (!swap) return;
    // Fees in other tokens are worth what Jupiter says. If it does not answer, this throws
    // and the swap is read again later.
    const price = swap.feeMint === WSOL ? 1 : (await pricesInSol([swap.feeMint]))[swap.feeMint];
    if (!price) throw new Error(`no price of ${swap.feeMint}`);
    const fee = Math.floor(Number(swap.fee) * price);
    const time = tx.blockTime ?? Math.floor(Date.now() / 1000);
    insertFee.run(signature, swap.trader, String(fee), time);
    const value = (BigInt(fee) * 10_000n) / BigInt(WIDGET_FEE_BPS);
    for (const [n, t] of swap.trades.entries()) {
      const sol = t.sol ?? value;
      if (sol > 0n)
        insertTrade.run(
          signature,
          // Apart from events of the program, should a route ever lead through its pool.
          100 + n,
          t.mint,
          swap.trader,
          "widget",
          t.isBuy ? 1 : 0,
          String(sol),
          String(t.tokens),
          Number(sol) / Number(t.tokens),
          time,
        );
    }
  };

export interface WidgetSwap {
  trader: string;
  feeMint: string;
  /** Base units of `feeMint`. */
  fee: bigint;
  /** `sol` is null for swaps between two other tokens. */
  trades: { mint: string; isBuy: boolean; sol: bigint | null; tokens: bigint }[];
}

/**
 * What a swap through Jupiter exchanged and what it paid into the fee account, read from the
 * balances before and after the transaction. Null if it was no swap.
 */
export function readSwap(
  tx: Pick<VersionedTransactionResponse, "meta" | "transaction">,
  feeAccount: string,
): WidgetSwap | null {
  const { meta, transaction } = tx;
  if (!meta) return null;
  const { message } = transaction;
  const accounts = message
    .getAccountKeys({ accountKeysFromLookups: meta.loadedAddresses })
    .keySegments()
    .flat()
    .map((key) => key.toBase58());

  const existed = new Set(meta.preTokenBalances?.map((b) => b.accountIndex));
  const changes = new Map<string, Map<string, bigint>>();
  const add = (owner: string, mint: string, amount: bigint) => {
    const own = changes.get(owner) ?? new Map<string, bigint>();
    changes.set(owner, own.set(mint, (own.get(mint) ?? 0n) + amount));
  };
  let [fee, feeMint] = [0n, ""];
  for (const [sign, balances] of [
    [-1n, meta.preTokenBalances],
    [1n, meta.postTokenBalances],
  ] as const) {
    for (const { accountIndex, mint, owner, uiTokenAmount } of balances ?? []) {
      const amount = sign * BigInt(uiTokenAmount.amount);
      if (accounts[accountIndex] === feeAccount) [fee, feeMint] = [fee + amount, mint];
      else if (owner) {
        add(owner, mint, amount);
        // The deposit of a new account is not part of the price.
        if (sign === 1n && !existed.has(accountIndex))
          add(owner, WSOL, BigInt(meta.postBalances[accountIndex]!) - (mint === WSOL ? amount : 0n));
      }
    }
  }
  // Withdrawals of the collected fees leave through the same account.
  if (fee <= 0n) return null;

  const signers = accounts.slice(0, message.header.numRequiredSignatures);
  for (const [i, signer] of signers.entries()) {
    const lamports = meta.postBalances[i]! - meta.preBalances[i]! + (i === 0 ? meta.fee : 0);
    add(signer, WSOL, BigInt(lamports));
  }
  const isTrader = (signer: string) => {
    const amounts = [...changes.get(signer)!.values()];
    return amounts.some((a) => a > 0n) && amounts.some((a) => a < 0n);
  };
  // Market makers sign their quotes and pay the network fee, so the trader is the other one.
  const trader = signers.findLast(isTrader);
  if (!trader) return null;

  const own = changes.get(trader)!;
  const sol = own.get(WSOL) ?? 0n;
  const moved = [...own].filter(([mint, amount]) => mint !== WSOL && amount !== 0n);
  if (moved.length !== 1 && moved.length !== 2) return null;
  const trades = moved.map(([mint, amount]) => {
    const isBuy = amount > 0n;
    return {
      mint,
      isBuy,
      sol: moved.length === 1 ? (isBuy ? -sol : sol) : null,
      tokens: isBuy ? amount : -amount,
    };
  });
  return { trader, feeMint, fee, trades };
}

/** Lamports a trader has paid in fees through the widget. */
export const paidFees = (trader: string): bigint =>
  readFees.all(trader).reduce((sum, row) => sum + BigInt(String(row.lamports)), 0n);

/** Gapless candles up to now; intervals without a trade are flat. */
export function candles(pool: string, interval: number): Candle[] {
  const floor = (time: number) => Math.floor(time / interval) * interval;
  const from = floor(Date.now() / 1000) - interval * (MAX_CANDLES - 1);
  const rows = db
    .prepare("SELECT time, price, sol FROM trades WHERE pool = ? AND time >= ? ORDER BY id")
    .all(pool, from);
  const previous = db
    .prepare("SELECT price FROM trades WHERE pool = ? AND time < ? ORDER BY id DESC LIMIT 1")
    .get(pool, from);
  const first = rows[0];
  if (!previous && !first) return [];

  const result: Candle[] = [];
  let close = Number((previous ?? first)!.price);
  const fillTo = (time: number) => {
    const start = result.length ? result.at(-1)!.time + interval : previous ? from : time;
    for (let t = start; t <= time; t += interval)
      result.push({ time: t, open: close, high: close, low: close, close, volume: 0 });
  };
  for (const row of rows) {
    fillTo(floor(Number(row.time)));
    const candle = result.at(-1)!;
    close = Number(row.price);
    candle.high = Math.max(candle.high, close);
    candle.low = Math.min(candle.low, close);
    candle.close = close;
    candle.volume += Number(row.sol);
  }
  fillTo(floor(Date.now() / 1000));
  return result;
}

export function trades(column: "pool" | "trader", value: string): TradeRow[] {
  return db
    .prepare(`SELECT * FROM trades WHERE ${column} = ? ORDER BY id DESC LIMIT 50`)
    .all(value)
    .map((r) => ({
      id: Number(r.id),
      signature: String(r.signature),
      pool: String(r.pool),
      kind: r.kind as TradeRow["kind"],
      isBuy: r.is_buy === 1,
      trader: String(r.trader),
      sol: String(r.sol),
      tokens: String(r.tokens),
      price: Number(r.price),
      time: Number(r.time),
    }));
}

export function stats(): Record<string, MarketStats> {
  const since = Math.floor(Date.now() / 1000) - DAY;
  const result: Record<string, MarketStats> = {};
  const before = db.prepare(
    "SELECT price FROM trades WHERE pool = ? AND time < ? ORDER BY id DESC LIMIT 1",
  );
  const recent = db.prepare("SELECT price, sol FROM trades WHERE pool = ? AND time >= ? ORDER BY id");
  for (const { pool } of db.prepare("SELECT DISTINCT pool FROM trades").all()) {
    const rows = recent.all(pool!, since);
    const open = Number((before.get(pool!, since) ?? rows[0])!.price);
    const prices = [open, ...rows.map((r) => Number(r.price))];
    result[String(pool)] = {
      open,
      high: prices.reduce((a, b) => Math.max(a, b)),
      low: prices.reduce((a, b) => Math.min(a, b)),
      volume: rows.reduce((sum, r) => sum + Number(r.sol), 0),
    };
  }
  return result;
}

/**
 * Sales of a trader, newest first, measured against the average price paid here. Sales of
 * tokens that came from elsewhere have no known cost and are left out.
 */
export function results(owner: string): TradeResult[] {
  const list: TradeResult[] = [];
  const holdings = new Map<string, { tokens: bigint; cost: bigint }>();
  for (const t of db.prepare("SELECT * FROM trades WHERE trader = ? ORDER BY id").all(owner)) {
    const [pool, tokens, sol] = [String(t.pool), BigInt(String(t.tokens)), BigInt(String(t.sol))];
    const held = holdings.get(pool) ?? { tokens: 0n, cost: 0n };
    holdings.set(pool, held);
    if (t.is_buy) {
      held.tokens += tokens;
      held.cost += sol;
    } else if (tokens <= held.tokens) {
      const cost = (held.cost * tokens) / held.tokens;
      held.tokens -= tokens;
      held.cost -= cost;
      list.push({
        key: `trade:${t.signature}:${t.event}`,
        pool,
        cost: Number(cost),
        proceeds: Number(sol),
        entryPrice: Number(cost) / Number(tokens),
        exitPrice: Number(sol) / Number(tokens),
        time: Number(t.time),
      });
    } else {
      holdings.delete(pool);
    }
  }
  return list.filter((r) => r.cost > 0).sort((a, b) => b.time - a.time);
}

/** Reads the program's trades and, if given, the swaps that paid fees into these accounts. */
export async function keepIndexing(feeAccounts: PublicKey[]): Promise<never> {
  const sources: [PublicKey, Store][] = [
    [PROGRAM_ID, storeTrades],
    ...feeAccounts.map((account): [PublicKey, Store] => [account, storeWidgetSwap(account)]),
  ];
  for (;;) {
    for (const [address, store] of sources) {
      try {
        await index(address, store);
      } catch (error) {
        console.error("Indexing failed, will retry:", String(error));
      }
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}
