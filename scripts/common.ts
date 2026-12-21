import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  Transaction,
  sendAndConfirmTransaction,
  type Signer,
  type TransactionInstruction,
} from "@solana/web3.js";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";

const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

export const RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8899";

export function loadWallet(): Keypair {
  const path = process.env.WALLET ?? `${homedir()}/.config/solana/id.json`;
  if (!existsSync(path)) throw new Error(`Wallet ${path} fehlt (Pfad über WALLET=... setzen)`);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
}

/** Connects and refuses mainnet unless it was asked for explicitly. */
export async function connect(): Promise<Connection> {
  const connection = new Connection(RPC_URL, "confirmed");
  if (
    (await connection.getGenesisHash()) === MAINNET_GENESIS &&
    !process.argv.includes("--mainnet")
  ) {
    throw new Error("Das ist Mainnet mit echtem Geld. Zum Bestätigen --mainnet anhängen.");
  }
  return connection;
}

export async function send(
  connection: Connection,
  payer: Keypair,
  ixs: TransactionInstruction[],
  extra: Signer[] = [],
): Promise<string> {
  const hasBudget = ixs.some((ix) => ix.programId.equals(ComputeBudgetProgram.programId));
  const budget = hasBudget ? [] : [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 })];
  return sendAndConfirmTransaction(
    connection,
    new Transaction().add(...budget, ...ixs),
    [payer, ...extra],
    { commitment: "confirmed" },
  );
}

export function requireLocalnet() {
  if (!/\/\/(127\.0\.0\.1|localhost)[:/]/.test(RPC_URL))
    throw new Error("Nur für das lokale Netz gedacht");
}
