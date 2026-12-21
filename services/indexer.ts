// Reads all MoonSwap trades from the blockchain into SQLite and serves price history.
//   RPC_URL=... PORT=8787 DB=moonswap.db npm run indexer
import { BorshCoder, EventParser, type Idl } from "@anchor-lang/core";
import { Connection, type ConfirmedSignatureInfo } from "@solana/web3.js";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import idl from "../app/src/idl/moonswap.json" with { type: "json" };
import type { Candle, MarketStats, TradeRow } from "../app/src/lib/api.ts";
import { PROGRAM_ID } from "../app/src/lib/moonswap.ts";

const RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8899";
const PORT = Number(process.env.PORT ?? 8787);
const POLL_MS = 2_000;
const PARALLEL_REQUESTS = 5;
const MAX_CANDLES = 1_000;
const DAY = 86_400;

const connection = new Connection(RPC_URL, "confirmed");
const parser = new EventParser(PROGRAM_ID, new BorshCoder(idl as Idl));

// One database per cluster, or a restarted local network would mix up its history.
const genesis = await connection.getGenesisHash();
const db = new DatabaseSync(process.env.DB ?? `moonswap-${genesis.slice(0, 8)}.db`);
db.exec(`
  PRAGMA journal_mode = WAL;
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
  CREATE TABLE IF NOT EXISTS cursor (id INTEGER PRIMARY KEY CHECK (id = 1), signature TEXT);
`);
const insertTrade = db.prepare(
  `INSERT OR IGNORE INTO trades
     (signature, event, pool, trader, kind, is_buy, sol, tokens, price, time)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      if (tx !== "failed") store(signature, tx.meta?.logMessages ?? []);
      saveCursor.run(signature);
    }
  }
}

function store(signature: string, logs: string[]) {
  let n = 0;
  for (const { name, data } of parser.parseLogs(logs)) {
    // The JSON IDL uses snake_case names.
    if (name !== "Trade") continue;
    insertTrade.run(
      signature,
      n++,
      data.pool.toBase58(),
      data.trader.toBase58(),
      Object.keys(data.kind)[0]!.replace(/^./, (c) => c.toLowerCase()),
      data.is_buy ? 1 : 0,
      data.sol_amount.toString(),
      data.token_amount.toString(),
      Number(data.reserve_sol) / Number(data.reserve_token),
      data.timestamp.toNumber(),
    );
  }
}

/** Gapless candles up to now; intervals without a trade are flat. */
function candles(pool: string, interval: number): Candle[] {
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

function trades(column: "pool" | "trader", value: string): TradeRow[] {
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

function stats(): Record<string, MarketStats> {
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

createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const pool = url.searchParams.get("pool") ?? "";
  const interval = Number(url.searchParams.get("interval"));
  const send = (status: number, body: unknown) => {
    response.writeHead(status, {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      "cache-control": "no-store",
    });
    response.end(JSON.stringify(body));
  };
  try {
    if (request.method !== "GET") return send(405, { error: "method" });
    if (url.pathname === "/candles") {
      if (!Number.isInteger(interval) || interval < 15 || interval > 7 * DAY)
        return send(400, { error: "interval" });
      return send(200, candles(pool, interval));
    }
    if (url.pathname === "/trades") {
      const trader = url.searchParams.get("trader");
      return send(200, trader ? trades("trader", trader) : trades("pool", pool));
    }
    if (url.pathname === "/stats") return send(200, stats());
    return send(404, { error: "not found" });
  } catch (error) {
    console.error(error);
    return send(500, { error: "internal" });
  }
}).listen(PORT, () => console.log(`Indexer: http://localhost:${PORT} (RPC ${RPC_URL})`));

for (;;) {
  try {
    await index();
  } catch (error) {
    console.error("Indexierung fehlgeschlagen, neuer Versuch folgt:", String(error));
  }
  await new Promise((r) => setTimeout(r, POLL_MS));
}
