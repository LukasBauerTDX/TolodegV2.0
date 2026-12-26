// Turns routes of Jupiter (see services/jupiter.ts) into instructions for the keeper.
import {
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  type AddressLookupTableAccount,
  type Connection,
} from "@solana/web3.js";
import type { OutsideRoute } from "./moonswap.ts";

/** A route found by Jupiter. Amounts are base units. */
export interface JupiterQuote {
  amountOut: string;
  minAmountOut: string;
  /** Usual priority fee right now, in millionths of a lamport per compute unit. */
  unitPrice: string;
  instructions: {
    programId: string;
    accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
    /** base64 */
    data: string;
  }[];
  lookupTables: string[];
}

export const MAX_TRANSACTION_BYTES = 1_232;
/** What `fillOrder` puts around a route at most; Jupiter keeps its route shorter by that. */
export const FILL_BYTES = 491;

export function toRoute(quote: JupiterQuote, taker: PublicKey): OutsideRoute {
  const instructions = quote.instructions.map(({ programId, accounts, data }) => {
    for (const { pubkey, isSigner } of accounts)
      if (isSigner && pubkey !== taker.toBase58())
        throw new Error("The route asks for the signature of a stranger.");
    return new TransactionInstruction({
      programId: new PublicKey(programId),
      keys: accounts.map((a) => ({ ...a, pubkey: new PublicKey(a.pubkey) })),
      data: Buffer.from(data, "base64"),
    });
  });
  return { instructions, unitPrice: BigInt(quote.unitPrice) };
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
