// Turns routes of 0x (see services/zeroex.ts) into instructions. Shared by app and keeper.
import {
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  type AddressLookupTableAccount,
  type Connection,
} from "@solana/web3.js";
import type { ZeroExQuote } from "./api.ts";

export const MAX_TRANSACTION_BYTES = 1_232;
/** What the instructions around a route need at most; 0x keeps its routes shorter by that. */
export const OWN_BYTES = { swap: 260, fill: 491 };

export function routeInstructions(
  quote: ZeroExQuote,
  taker: PublicKey,
): TransactionInstruction[] {
  return quote.instructions.map(({ programId, accounts, data }) => {
    for (const { pubkey, isSigner } of accounts)
      if (isSigner && pubkey !== taker.toBase58())
        throw new Error("The route asks for the signature of a stranger.");
    return new TransactionInstruction({
      programId: new PublicKey(programId),
      keys: accounts.map((a) => ({ ...a, pubkey: new PublicKey(a.pubkey) })),
      data: Buffer.from(data, "base64"),
    });
  });
}

export async function loadLookupTables(
  connection: Connection,
  addresses: string[],
): Promise<AddressLookupTableAccount[]> {
  const tables = await Promise.all(
    [...new Set(addresses)].map((a) => connection.getAddressLookupTable(new PublicKey(a))),
  );
  return tables.map((t) => t.value).filter((t) => t !== null);
}

/** A versioned transaction: only those can use lookup tables. */
export function compile(
  payer: PublicKey,
  recentBlockhash: string,
  instructions: TransactionInstruction[],
  lookupTables: AddressLookupTableAccount[],
): VersionedTransaction {
  const message = new TransactionMessage({ payerKey: payer, recentBlockhash, instructions });
  const tx = new VersionedTransaction(message.compileToV0Message(lookupTables));
  if (tx.serialize().length > MAX_TRANSACTION_BYTES) throw new Error("Transaction too large");
  return tx;
}
