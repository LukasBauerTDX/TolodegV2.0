// Confirms fees that traders have paid through Jupiter's widget, so that the program refunds
// them in MSW. The operator only signs; the trader sends the transaction.
import { PublicKey, Transaction } from "@solana/web3.js";
import { MoonSwapClient } from "../app/src/lib/moonswap.ts";
import { loadWallet } from "../scripts/common.ts";
import { connection } from "./db.ts";
import { HttpError } from "./http.ts";
import { paidFees } from "./market.ts";

const client = new MoonSwapClient(connection);

export async function claimRefund(address: unknown): Promise<{ transaction: string }> {
  let trader: PublicKey;
  try {
    trader = new PublicKey(String(address));
  } catch {
    throw new HttpError(400, "Invalid address.");
  }
  const operator = loadWallet();
  const config = await client.config();
  if (!config?.params.refundOperator.equals(operator.publicKey))
    throw new HttpError(503, "Refunds are not set up on this server.");
  const total = paidFees(trader.toBase58());
  if (total <= (await client.refundedFees(trader)))
    throw new HttpError(409, "There is nothing to collect.");
  const [msw] = await client.tokens([config.mswMint]);
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
  const tx = new Transaction({ feePayer: trader, blockhash, lastValidBlockHeight });
  tx.add(...(await client.claimRefund(trader, total, config, msw!)));
  tx.partialSign(operator);
  return { transaction: tx.serialize({ requireAllSignatures: false }).toString("base64") };
}
