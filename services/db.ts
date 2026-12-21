import { Connection } from "@solana/web3.js";
import { DatabaseSync } from "node:sqlite";

export const RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8899";
export const connection = new Connection(RPC_URL, "confirmed");

// One database per cluster, or a restarted local network would mix up its history. Trades
// can always be read from the blockchain again; profiles and posts exist only here.
const path =
  process.env.DB ?? `moonswap-${(await connection.getGenesisHash()).slice(0, 8)}.db`;
export const db = new DatabaseSync(path);
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
