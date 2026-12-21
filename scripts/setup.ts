// Launches MoonSwap on a cluster where the program is already deployed. Safe to re-run:
// finished steps are skipped.
//
//   1. create MSW (Token-2022, name and symbol on-chain, fixed supply of 1 billion)
//   2. initialize the program and fill the reward vault
//   3. open the MSW/SOL pool and make it the price source for rewards
import BN from "bn.js";
import {
  AuthorityType,
  ExtensionType,
  LENGTH_SIZE,
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
  TYPE_SIZE,
  createAssociatedTokenAccountIdempotentInstruction,
  createInitializeMetadataPointerInstruction,
  createInitializeMint2Instruction,
  createMintToInstruction,
  createSetAuthorityInstruction,
  createTransferCheckedInstruction,
  getMintLen,
} from "@solana/spl-token";
import {
  createInitializeInstruction,
  createUpdateAuthorityInstruction,
  pack,
  type TokenMetadata,
} from "@solana/spl-token-metadata";
import { Keypair, PublicKey, SystemProgram, type Connection } from "@solana/web3.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseAmount } from "../app/src/lib/math.ts";
import {
  CONFIG,
  MoonSwapClient,
  PROGRAM_ID,
  REWARD_VAULT,
  ata,
  type ConfigParams,
} from "../app/src/lib/moonswap.ts";
import { connect, loadWallet, send } from "./common.ts";

const DECIMALS = 9;
const amount = (name: string, fallback: string, decimals = DECIMALS): bigint => {
  const value = parseAmount(process.env[name] ?? fallback, decimals);
  if (value === null) throw new Error(`${name} ist keine gültige Zahl`);
  return value;
};

const SUPPLY = amount("MSW_SUPPLY", "1000000000");
const REWARD_ALLOCATION = amount("MSW_REWARDS", "600000000");
const POOL_MSW = amount("POOL_MSW", "10000000");
const POOL_SOL = amount("POOL_SOL", "10");
const TWAP_WINDOW = Number(process.env.TWAP_WINDOW ?? 600);
const METADATA_URI = process.env.MSW_METADATA_URI ?? "";

async function createMsw(connection: Connection, admin: Keypair): Promise<PublicKey> {
  // Remembered per cluster so that an interrupted run does not mint a second MSW.
  const file = `deployments/${await connection.getGenesisHash()}.json`;
  if (existsSync(file)) {
    const known = new PublicKey(JSON.parse(readFileSync(file, "utf8")).mswMint);
    if (await connection.getAccountInfo(known)) return known;
  }
  const mint = Keypair.generate();
  const metadata: TokenMetadata = {
    mint: mint.publicKey,
    name: "MoonSwap",
    symbol: "MSW",
    uri: METADATA_URI,
    additionalMetadata: [],
  };
  const space = getMintLen([ExtensionType.MetadataPointer]);
  const rent = await connection.getMinimumBalanceForRentExemption(
    space + TYPE_SIZE + LENGTH_SIZE + pack(metadata).length,
  );
  const me = admin.publicKey;
  const program = TOKEN_2022_PROGRAM_ID;
  const account = ata(me, { mint: mint.publicKey, program });
  // One transaction: MSW exists either complete with fixed supply or not at all.
  await send(
    connection,
    admin,
    [
      SystemProgram.createAccount({
        fromPubkey: me,
        newAccountPubkey: mint.publicKey,
        lamports: rent,
        space,
        programId: program,
      }),
      createInitializeMetadataPointerInstruction(mint.publicKey, null, mint.publicKey, program),
      createInitializeMint2Instruction(mint.publicKey, DECIMALS, me, null, program),
      createInitializeInstruction({
        programId: program,
        metadata: mint.publicKey,
        updateAuthority: me,
        mint: mint.publicKey,
        mintAuthority: me,
        name: metadata.name,
        symbol: metadata.symbol,
        uri: metadata.uri,
      }),
      createAssociatedTokenAccountIdempotentInstruction(me, account, me, mint.publicKey, program),
      createMintToInstruction(mint.publicKey, account, me, SUPPLY, [], program),
      createSetAuthorityInstruction(
        mint.publicKey,
        me,
        AuthorityType.MintTokens,
        null,
        [],
        program,
      ),
      // Keep the metadata editable only while there is no logo/description URI yet.
      ...(METADATA_URI
        ? [
            createUpdateAuthorityInstruction({
              programId: program,
              metadata: mint.publicKey,
              oldAuthority: me,
              newAuthority: null,
            }),
          ]
        : []),
    ],
    [mint],
  );
  mkdirSync("deployments", { recursive: true });
  writeFileSync(file, JSON.stringify({ mswMint: mint.publicKey.toBase58() }, null, 2) + "\n");
  return mint.publicKey;
}

const connection = await connect();
const admin = loadWallet();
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
    rewardBps: 100,
    dailyRewardCap: new BN(amount("DAILY_REWARD_CAP", "1000000").toString()),
    maxTxCostLamports: new BN(100_000),
    twapWindowSecs: new BN(TWAP_WINDOW),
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

const [msw, sol] = await client.tokens([config.mswMint, NATIVE_MINT]);
if (!msw || !sol) throw new Error("MSW oder WSOL fehlt auf diesem Cluster");

if ((await client.tokenBalance(REWARD_VAULT)) === 0n && config.rewardsTotal.isZero()) {
  await send(connection, admin, [
    createTransferCheckedInstruction(
      ata(admin.publicKey, msw),
      msw.mint,
      REWARD_VAULT,
      admin.publicKey,
      REWARD_ALLOCATION,
      DECIMALS,
      [],
      msw.program,
    ),
  ]);
}

let pool = await client.pool(msw.mint, sol.mint);
if (!pool) {
  await send(connection, admin, await client.createPool(admin.publicKey, msw, sol));
  pool = (await client.pool(msw.mint, sol.mint))!;
}
if (pool.state.reserveA.isZero()) {
  await send(
    connection,
    admin,
    await client.addLiquidity(admin.publicKey, msw, sol, POOL_MSW, POOL_SOL, [0n, 0n], 0n),
  );
}
const adminPool = { admin: admin.publicKey, config: CONFIG, pool: pool.address };
if (!config.referencePool) {
  await send(connection, admin, [
    await methods.setReferencePool().accountsStrict(adminPool).instruction(),
  ]);
}
if (!pool.state.rewardsEnabled) {
  await send(connection, admin, [
    await methods.setPoolRewards(true).accountsStrict(adminPool).instruction(),
  ]);
}
console.log(`Pool    ${pool.address.toBase58()} (MSW/SOL)`);
console.log(
  `Fertig. Rewards starten nach dem ersten Preisfenster von ${config.params.twapWindowSecs} s.`,
);
