import {
  AddressLookupTableProgram,
  ComputeBudgetProgram,
  Connection,
  Keypair,
  SYSVAR_SLOT_HASHES_PUBKEY,
  Transaction,
  sendAndConfirmTransaction,
  type AddressLookupTableAccount,
  type PublicKey,
  type Signer,
  type TransactionInstruction,
} from "@solana/web3.js";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { compile } from "../app/src/lib/zeroex.ts";

const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

export const RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8899";

export function loadWallet(): Keypair {
  const path = process.env.WALLET ?? `${homedir()}/.config/solana/id.json`;
  if (!existsSync(path)) throw new Error(`Wallet ${path} not found (set its path with WALLET=...)`);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
}

/** Connects and refuses mainnet unless it was asked for explicitly. */
export async function connect(): Promise<Connection> {
  const connection = new Connection(RPC_URL, "confirmed");
  if (
    (await connection.getGenesisHash()) === MAINNET_GENESIS &&
    !process.argv.includes("--mainnet")
  ) {
    throw new Error("This is mainnet with real money. Append --mainnet to confirm.");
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

/** Like `send`, for transactions that need lookup tables. */
export async function sendVersioned(
  connection: Connection,
  payer: Keypair,
  ixs: TransactionInstruction[],
  lookupTables: AddressLookupTableAccount[],
): Promise<string> {
  const latest = await connection.getLatestBlockhash();
  const tx = compile(payer.publicKey, latest.blockhash, ixs, lookupTables);
  tx.sign([payer]);
  const signature = await connection.sendTransaction(tx);
  const { value } = await connection.confirmTransaction({ signature, ...latest });
  if (value.err) throw new Error(JSON.stringify(value.err));
  return signature;
}

/** Creates a lookup table; the payer can extend or close it later. */
export async function createLookupTable(
  connection: Connection,
  payer: Keypair,
  addresses: PublicKey[],
): Promise<PublicKey> {
  const authority = payer.publicKey;
  // The latest slot the program knows: a list of a length (8 bytes), slots and hashes.
  const hashes = await connection.getAccountInfo(SYSVAR_SLOT_HASHES_PUBKEY);
  const [create, address] = AddressLookupTableProgram.createLookupTable({
    authority,
    payer: authority,
    recentSlot: hashes!.data.readBigUInt64LE(8),
  });
  await send(connection, payer, [create]);
  for (let i = 0; i < addresses.length; i += 20) {
    await send(connection, payer, [
      AddressLookupTableProgram.extendLookupTable({
        lookupTable: address,
        authority,
        payer: authority,
        addresses: addresses.slice(i, i + 20),
      }),
    ]);
  }
  return address;
}

export function requireLocalnet() {
  if (!/\/\/(127\.0\.0\.1|localhost)[:/]/.test(RPC_URL))
    throw new Error("For the local network only");
}
