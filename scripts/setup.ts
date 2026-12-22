// Launches MoonSwap on a cluster where the program is already deployed. Safe to re-run:
// finished steps are skipped.
//
//   1. create MSW (Token-2022, name and symbol on-chain, fixed supply of 1 billion)
//   2. initialize the program and fill the reward vault
//   3. open the MSW/SOL pool and make it the price source for refunds
//   4. open the SOL lending pool that funds long positions, and MSW staking
//   5. create the address lookup table for trades through 0x
import BN from "bn.js";
import { TOKEN_2022_PROGRAM_ID, createTransferCheckedInstruction } from "@solana/spl-token";
import { PublicKey, SystemProgram, type Connection, type Keypair } from "@solana/web3.js";
import { parseAmount } from "../app/src/lib/math.ts";
import {
  CONFIG,
  MoonSwapClient,
  PROGRAM_ID,
  REWARD_VAULT,
  SOL,
  ata,
  lendPoolAddress,
  type ConfigParams,
} from "../app/src/lib/moonswap.ts";
import { connect, createLookupTable, loadWallet, send } from "./common.ts";
import { deployment, remember } from "./deployment.ts";
import { createToken } from "./token.ts";

const DECIMALS = 9;
const amount = (name: string, fallback: string, decimals = DECIMALS): bigint => {
  const value = parseAmount(process.env[name] ?? fallback, decimals);
  if (value === null) throw new Error(`${name} is not a valid number`);
  return value;
};

const SUPPLY = amount("MSW_SUPPLY", "1000000000");
const REFUND_ALLOCATION = amount("MSW_REFUNDS", "600000000");
const POOL_MSW = amount("POOL_MSW", "10000000");
const POOL_SOL = amount("POOL_SOL", "10");
const METADATA_URI = process.env.MSW_METADATA_URI ?? "";

async function createMsw(connection: Connection, admin: Keypair): Promise<PublicKey> {
  // Remembered per cluster so that an interrupted run does not mint a second MSW.
  const known = deployment(cluster).mswMint;
  if (known && (await connection.getAccountInfo(new PublicKey(known)))) return new PublicKey(known);
  const mint = await createToken(connection, admin, {
    name: "MoonSwap",
    symbol: "MSW",
    uri: METADATA_URI,
    decimals: DECIMALS,
    supply: SUPPLY,
  });
  remember(cluster, { mswMint: mint.toBase58() });
  return mint;
}

const connection = await connect();
const admin = loadWallet();
const cluster = await connection.getGenesisHash();
const client = new MoonSwapClient(connection);
const { methods } = client.program;
console.log(`Admin   ${admin.publicKey.toBase58()}`);

let config = await client.config();
if (!config) {
  const mswMint = await createMsw(connection, admin);
  const params: ConfigParams = {
    treasury: new PublicKey(process.env.TREASURY ?? admin.publicKey),
    lpFeeBps: 25,
    protocolFeeBps: 5,
    stakerShareBps: 5_000,
    refundBps: 10_000,
    dailyRefundCap: new BN(amount("DAILY_REFUND_CAP", "1000000").toString()),
    priceWindowSecs: 600,
    maxLeverage: 5,
    maintenanceMarginBps: 800,
  };
  await send(connection, admin, [
    await methods
      .initialize(params)
      .accountsStrict({
        admin: admin.publicKey,
        config: CONFIG,
        mswMint,
        rewardVault: REWARD_VAULT,
        program: PROGRAM_ID,
        programData: PublicKey.findProgramAddressSync(
          [PROGRAM_ID.toBuffer()],
          new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111"),
        )[0],
        tokenProgram: TOKEN_2022_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction(),
  ]);
  config = (await client.config())!;
}
console.log(`MSW     ${config.mswMint.toBase58()}`);

const [msw] = await client.tokens([config.mswMint]);
if (!msw) throw new Error("MSW does not exist on this cluster");

if ((await client.tokenBalance(REWARD_VAULT)) === 0n && config.refundedTotal.isZero()) {
  await send(connection, admin, [
    createTransferCheckedInstruction(
      ata(admin.publicKey, msw),
      msw.mint,
      REWARD_VAULT,
      admin.publicKey,
      REFUND_ALLOCATION,
      DECIMALS,
      [],
      msw.program,
    ),
  ]);
}

let pool = await client.pool(msw.mint);
if (!pool) {
  await send(connection, admin, await client.createPool(admin.publicKey, msw));
  pool = (await client.pool(msw.mint))!;
}
if (pool.state.reserveToken.isZero()) {
  await send(
    connection,
    admin,
    await client.addLiquidity(admin.publicKey, msw, POOL_MSW, POOL_SOL, null, 0n),
  );
}
const adminPool = { admin: admin.publicKey, config: CONFIG, pool: pool.address };
if (!config.referencePool) {
  await send(connection, admin, [
    await methods.setReferencePool().accountsStrict(adminPool).instruction(),
    await methods.setPoolFeatures(true, false).accountsStrict(adminPool).instruction(),
  ]);
}
if (!(await connection.getAccountInfo(lendPoolAddress(SOL.mint)))) {
  await send(connection, admin, await client.createLendPool(admin.publicKey, SOL));
}
if (!(await client.stakePool())) {
  await send(connection, admin, await client.createStakePool(admin.publicKey, msw));
}
const table = deployment(cluster).lookupTable;
if (!table || !(await connection.getAccountInfo(new PublicKey(table)))) {
  const accounts = client.commonAccounts((await client.config())!);
  const created = await createLookupTable(connection, admin, accounts);
  remember(cluster, { lookupTable: created.toBase58() });
}
console.log(`Lookup  ${deployment(cluster).lookupTable} (LOOKUP_TABLE for api and keeper)`);
console.log(`Pool    ${pool.address.toBase58()} (MSW/SOL)`);
console.log("Done.");
