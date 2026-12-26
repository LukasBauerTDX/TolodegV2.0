// Creates the operator wallet of this server, unless it exists, and shows its address.
//   npm run wallet
import { Keypair } from "@solana/web3.js";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { loadWallet } from "./common.ts";

const path = (process.env.WALLET ??= "secrets/operator.json");
if (!existsSync(path)) {
  mkdirSync(dirname(path), { recursive: true });
  const key = JSON.stringify([...Keypair.generate().secretKey]);
  // "wx" never overwrites a wallet.
  writeFileSync(path, key, { mode: 0o600, flag: "wx" });
  console.log(`Created ${path}. Whoever has this file has its SOL. Make a backup.`);
}
console.log(loadWallet().publicKey.toBase58());
