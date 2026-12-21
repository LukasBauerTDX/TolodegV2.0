// Shared by demo and end-to-end test: a listed token with pool and lending pools.
import type { Connection, Keypair } from "@solana/web3.js";
import {
  CONFIG,
  SOL,
  lendPoolAddress,
  poolAddress,
  type MoonSwapClient,
  type Token,
} from "../app/src/lib/moonswap.ts";
import { send } from "./common.ts";
import { createToken } from "./token.ts";

export const DECIMALS = 6;
export const UNIT = 1_000_000n;
export const ONE_SOL = 1_000_000_000n;

export interface Listing {
  name: string;
  symbol: string;
  /** Initial pool, whole units. */
  poolTokens: bigint;
  poolSol: bigint;
}

export async function listToken(
  connection: Connection,
  client: MoonSwapClient,
  admin: Keypair,
  { name, symbol, poolTokens, poolSol }: Listing,
): Promise<Token> {
  const me = admin.publicKey;
  const supply = poolTokens * 10n * UNIT;
  const mint = await createToken(connection, admin, {
    name,
    symbol,
    uri: "",
    decimals: DECIMALS,
    supply,
  });
  const token = (await client.tokens([mint]))[0]!;
  await send(connection, admin, [
    ...(await client.createPool(me, token)),
    ...(await client.createLendPool(me, token)),
    await client.program.methods
      .setPoolFeatures(true, true)
      .accountsStrict({ admin: me, config: CONFIG, pool: poolAddress(mint) })
      .instruction(),
  ]);
  const deposit = [poolTokens * UNIT, poolSol * ONE_SOL] as const;
  await send(connection, admin, await client.addLiquidity(me, token, ...deposit, null, 0n));
  await send(connection, admin, await client.lend(me, token, (poolTokens * UNIT) / 4n));
  if (!(await connection.getAccountInfo(lendPoolAddress(SOL.mint))))
    await send(connection, admin, await client.createLendPool(me, SOL));
  await send(connection, admin, await client.lend(me, SOL, (poolSol * ONE_SOL) / 4n));
  return token;
}
