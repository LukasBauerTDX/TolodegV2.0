// Shared by demo, 0x mock and end-to-end test: listed tokens with pool and lending pools.
import type { Connection, Keypair } from "@solana/web3.js";
import { quoteExactIn } from "../app/src/lib/math.ts";
import {
  CONFIG,
  SOL,
  describeError,
  feeBps,
  lendPoolAddress,
  poolAddress,
  reservesOf,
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
  /** Refunds and margin trading. */
  isVetted = true,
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
      .setPoolFeatures(isVetted, isVetted)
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

export interface Market {
  token: Token;
  /** Price in the units of the listing: SOL per token. */
  start: number;
}

/** Lists what does not exist yet, recognized by its symbol. */
export async function ensureListed(
  connection: Connection,
  client: MoonSwapClient,
  admin: Keypair,
  listings: Listing[],
  isVetted = true,
): Promise<Market[]> {
  if (!(await client.config())) throw new Error("Run npm run setup first");
  const known = await client.tokens((await client.pools()).map((p) => p.state.tokenMint));
  const markets = [];
  for (const listing of listings) {
    const token =
      known.find((t) => t.symbol === listing.symbol) ??
      (await listToken(connection, client, admin, listing, isVetted));
    console.log(`${token.symbol}/SOL ${token.mint.toBase58()}`);
    markets.push({ token, start: Number(listing.poolSol) / Number(listing.poolTokens) });
  }
  return markets;
}

/** Random walk of all prices, gently pulled back to where they started. Never returns. */
export async function tradeAtRandom(
  connection: Connection,
  client: MoonSwapClient,
  trader: Keypair,
  markets: Market[],
): Promise<never> {
  const config = (await client.config())!;
  const [msw] = await client.tokens([config.mswMint]);
  for (;;) {
    for (const { token, start } of markets) {
      try {
        const reserves = reservesOf((await client.pool(token.mint))!);
        const price = (Number(reserves.sol) / Number(reserves.token)) * 10 ** (token.decimals - 9);
        const isBuy = Math.random() < 0.5 - Math.log(price / start) * 0.6;
        const size =
          BigInt(Math.floor(Number(reserves.sol) * 0.004 * Math.random() ** 3)) + ONE_SOL / 10n;
        const amount = isBuy ? size : (size * reserves.token) / reserves.sol;
        const quote = quoteExactIn(isBuy, amount, reserves, feeBps(config));
        if (!quote) continue;
        const me = trader.publicKey;
        await send(connection, trader, await client.swap(me, token, isBuy, quote, 300n, config, msw!));
      } catch (error) {
        console.warn(`${token.symbol}: ${describeError(error)}`);
      }
    }
    await new Promise((r) => setTimeout(r, 500 + Math.random() * 1_500));
  }
}
