// Reads all trades from the blockchain into the database and answers questions about them.
import { BorshCoder, EventParser, type Idl } from "@anchor-lang/core";
import { NATIVE_MINT } from "@solana/spl-token";
import type { ConfirmedSignatureInfo, VersionedTransactionResponse } from "@solana/web3.js";
import idl from "../app/src/idl/moonswap.json" with { type: "json" };
import type { Candle, MarketStats, TradeResult, TradeRow } from "../app/src/lib/api.ts";
import { PROGRAM_ID } from "../app/src/lib/moonswap.ts";
import { connection, db } from "./db.ts";

const POLL_MS = 2_000;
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
  CREATE TABLE IF NOT EXISTS closed_positions (
    position TEXT PRIMARY KEY,
    pool TEXT NOT NULL,
    owner TEXT NOT NULL,
    is_long INTEGER NOT NULL,
    liquidated INTEGER NOT NULL,
    collateral INTEGER NOT NULL,
    payout INTEGER NOT NULL,
    entry_sol INTEGER NOT NULL,
    entry_token REAL NOT NULL,
    exit_sol INTEGER NOT NULL,
    exit_token REAL NOT NULL,
    opened_at INTEGER NOT NULL,
    closed_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS closed_by_owner ON closed_positions (owner);
  CREATE TABLE IF NOT EXISTS cursor (id INTEGER PRIMARY KEY CHECK (id = 1), signature TEXT);
`);
const insertTrade = db.prepare(
  `INSERT OR IGNORE INTO trades
     (signature, event, pool, trader, kind, is_buy, sol, tokens, price, time)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
);
const insertClosed = db.prepare(
  "INSERT OR REPLACE INTO closed_positions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
);
const saveCursor = db.prepare("INSERT OR REPLACE INTO cursor VALUES (1, ?)");

/** Everything after the cursor, oldest first. */
async function newSignatures(until?: string): Promise<ConfirmedSignatureInfo[]> {
  const all: ConfirmedSignatureInfo[] = [];
  for (;;) {
    const before = all.at(-1)?.signature;
    const page = await connection.getSignaturesForAddress(PROGRAM_ID, { until, before });
    all.push(...page);
    if (page.length < 1_000) return all.reverse();
  }
}

async function index() {
  const cursor = db.prepare("SELECT signature FROM cursor").get()?.signature as string | undefined;
  const signatures = await newSignatures(cursor);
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
      if (tx !== "failed") store(signature, tx);
      saveCursor.run(signature);
    }
  }
}

function store(signature: string, tx: VersionedTransactionResponse) {
  let n = 0;
  // The JSON IDL uses snake_case names.
  const events = [...parser.parseLogs(tx.meta?.logMessages ?? [])];
  for (const { name, data } of events) {
    if (name === "Trade") {
      // Orders filled with outside liquidity have no pool and hence no reserves.
      const [sol, tokens] = data.reserve_token.isZero()
        ? [data.sol_amount, data.token_amount]
        : [data.reserve_sol, data.reserve_token];
      insertTrade.run(
        signature,
        n++,
        data.pool.toBase58(),
        data.trader.toBase58(),
        Object.keys(data.kind)[0]!.replace(/^./, (c) => c.toLowerCase()),
        data.is_buy ? 1 : 0,
        data.sol_amount.toString(),
        data.token_amount.toString(),
        Number(sol) / Number(tokens),
        data.timestamp.toNumber(),
      );
    } else if (name === "FeePaid") {
      const refund = events.find((e) => e.name === "FeeRefunded")?.data.msw_amount;
      const value = (BigInt(data.fee.toString()) * 10_000n) / BigInt(data.fee_bps);
      const trader = data.payer.toBase58();
      for (const t of externalTrades(tx, trader, value, BigInt(refund?.toString() ?? 0)))
        insertTrade.run(
          signature,
          n++,
          t.mint,
          trader,
          "external",
          t.isBuy ? 1 : 0,
          String(t.sol),
          String(t.tokens),
          Number(t.sol) / Number(t.tokens),
          data.timestamp.toNumber(),
        );
    } else if (name === "PositionClosed") {
      insertClosed.run(
        data.position.toBase58(),
        data.pool.toBase58(),
        data.owner.toBase58(),
        data.is_long ? 1 : 0,
        data.liquidated ? 1 : 0,
        Number(data.collateral),
        Number(data.payout),
        Number(data.entry_sol),
        Number(data.entry_token),
        Number(data.exit_sol),
        Number(data.exit_token),
        data.opened_at.toNumber(),
        data.closed_at.toNumber(),
      );
    }
  }
}

/**
 * What a swap through 0x exchanged. The program does not see it, but the balances before
 * and after the transaction tell. `value` is used for swaps from token to token.
 */
export function externalTrades(
  tx: Pick<VersionedTransactionResponse, "meta">,
  trader: string,
  value: bigint,
  mswRefund: bigint,
): { mint: string; isBuy: boolean; sol: bigint; tokens: bigint }[] {
  const { meta } = tx;
  if (!meta) return [];
  const change = new Map<string, bigint>();
  // The trader pays for the transaction and is therefore its first account.
  let sol = BigInt(meta.postBalances[0]! - meta.preBalances[0]! + meta.fee);
  const known = new Set(meta.preTokenBalances?.map((b) => b.accountIndex));
  for (const [sign, balances] of [
    [-1n, meta.preTokenBalances],
    [1n, meta.postTokenBalances],
  ] as const) {
    for (const { accountIndex, mint, owner, uiTokenAmount } of balances ?? []) {
      if (owner !== trader) continue;
      const amount = sign * BigInt(uiTokenAmount.amount);
      if (mint === WSOL) sol += amount;
      else change.set(mint, (change.get(mint) ?? 0n) + amount);
      // The deposit of a new account is not part of the price.
      if (sign === 1n && !known.has(accountIndex))
        sol += BigInt(meta.postBalances[accountIndex]!) - (mint === WSOL ? amount : 0n);
    }
  }
  const refund = [...change].find(([, amount]) => mswRefund > 0n && amount === mswRefund);
  if (refund) change.delete(refund[0]);
  const moved = [...change].filter(([, amount]) => amount !== 0n);
  const isPair = moved.length === 1;
  if (!isPair && moved.length !== 2) return [];
  return moved
    .map(([mint, amount]) => {
      const isBuy = amount > 0n;
      const paid = isBuy ? -sol : sol;
      return { mint, isBuy, sol: isPair ? paid : value, tokens: isBuy ? amount : -amount };
    })
    .filter((t) => t.sol > 0n);
}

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
 * Realized results of a trader, newest first: closed margin positions, and spot sales
 * measured against the average price paid on MoonSwap. Sales of tokens that came from
 * elsewhere have no known cost and are left out.
 */
export function results(owner: string): TradeResult[] {
  const list: TradeResult[] = db
    .prepare("SELECT * FROM closed_positions WHERE owner = ?")
    .all(owner)
    .map((p) => ({
      key: `position:${p.position}`,
      pool: String(p.pool),
      kind: p.is_long ? "long" : "short",
      liquidated: p.liquidated === 1,
      cost: Number(p.collateral),
      proceeds: Number(p.payout),
      leverage: Number(p.entry_sol) / Number(p.collateral),
      entryPrice: Number(p.entry_sol) / Number(p.entry_token),
      exitPrice: Number(p.exit_sol) / Number(p.exit_token),
      time: Number(p.closed_at),
    }));

  const holdings = new Map<string, { tokens: bigint; cost: bigint }>();
  const spot = db
    .prepare(
      "SELECT * FROM trades WHERE trader = ? AND kind IN ('swap', 'limitOrder', 'external') ORDER BY id",
    )
    .all(owner);
  for (const t of spot) {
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
        kind: "spot",
        liquidated: false,
        cost: Number(cost),
        proceeds: Number(sol),
        leverage: 1,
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

export async function keepIndexing(): Promise<never> {
  for (;;) {
    try {
      await index();
    } catch (error) {
      console.error("Indexing failed, will retry:", String(error));
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}
