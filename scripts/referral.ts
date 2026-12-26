// Opens the accounts that collect the fees of Jupiter's widget. They belong to WALLET, whose
// keeper passes them on to FEE_WALLET. Safe to re-run: what exists is skipped.
//   RPC_URL=... WALLET=operator.json npm run referral -- --mainnet
//   REFERRAL_MINTS  tokens that fees may arrive in, comma separated symbols from
//                   services/tokens.json. Each one costs a deposit of 0.002 SOL. For trades
//                   between other tokens Jupiter takes no fee for you. Default: USDC,USDT
import { PublicKey } from "@solana/web3.js";
import { MoonSwapClient, SOL } from "../app/src/lib/moonswap.ts";
import * as external from "../services/external.ts";
import { createReferral, feeAccount, findReferral, openFeeAccount } from "../services/referral.ts";
import { connect, loadWallet, send } from "./common.ts";

const symbols = (process.env.REFERRAL_MINTS ?? "USDC,USDT").split(",").filter(Boolean);
const listed = external.tokens();
const mints = symbols.map((symbol) => {
  const token = listed.find((t) => t.symbol === symbol.trim());
  if (!token) throw new Error(`${symbol} is not in services/tokens.json`);
  return new PublicKey(token.mint);
});

const connection = await connect();
const wallet = loadWallet();
const me = wallet.publicKey;
if (!(await findReferral(connection, me))) await send(connection, wallet, [createReferral(me)]);
const referral = (await findReferral(connection, me))!;
console.log(`Referral account ${referral.address.toBase58()}, your share ${referral.shareBps / 100}%`);

const tokens = [SOL, ...(await new MoonSwapClient(connection).tokens(mints))];
const accounts = await connection.getMultipleAccountsInfo(
  tokens.map((t) => feeAccount(referral.address, t)),
);
const missing = tokens.filter((_, i) => !accounts[i]);
if (missing.length > 0)
  await send(connection, wallet, missing.map((t) => openFeeAccount(me, referral.address, t)));
console.log(`Fees can arrive in ${tokens.map((t) => t.symbol).join(", ")}`);
console.log("Done. Restart server and keeper to use it.");
