import { AnchorProvider, Program, type IdlAccounts, type IdlTypes } from "@anchor-lang/core";
import {
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createSyncNativeInstruction,
  getAssociatedTokenAddressSync,
  getTokenMetadata,
  unpackMint,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SystemProgram,
  type TransactionInstruction,
} from "@solana/web3.js";
import BN from "bn.js";
import idl from "../idl/moonswap.json" with { type: "json" };
import type { Moonswap } from "../idl/moonswap.ts";
import { matchingDeposit, quoteExactIn, withSlippage, type Fees } from "./math.ts";

export type PoolState = IdlAccounts<Moonswap>["pool"];
export type ConfigState = IdlAccounts<Moonswap>["config"];
export type ConfigParams = IdlTypes<Moonswap>["configParams"];

export interface Pool {
  address: PublicKey;
  state: PoolState;
}

export interface Token {
  mint: PublicKey;
  program: PublicKey;
  decimals: number;
  symbol: string;
  name: string;
}

/** One or two pools leading from `mints[0]` to `mints.at(-1)`. */
export interface Route {
  pools: Pool[];
  mints: PublicKey[];
  amountIn: bigint;
  amountOut: bigint;
  /** Loss against the current mid price including fees, 0..1. */
  priceImpact: number;
}

export const PROGRAM_ID = new PublicKey(idl.address);
const METAPLEX_ID = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const COMPUTE_UNIT_LIMIT = 200_000;
export const PRIORITY_MICRO_LAMPORTS = 10_000;
export const NETWORK_FEE_LAMPORTS =
  5_000n + BigInt((COMPUTE_UNIT_LIMIT * PRIORITY_MICRO_LAMPORTS) / 1_000_000);

const seed = (s: string) => Buffer.from(s);
const pda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];

export const CONFIG = pda(seed("config"));
export const REWARD_VAULT = pda(seed("reward_vault"));

export function sortMints(x: PublicKey, y: PublicKey): [PublicKey, PublicKey] {
  return Buffer.compare(x.toBuffer(), y.toBuffer()) < 0 ? [x, y] : [y, x];
}
export function poolAddress(x: PublicKey, y: PublicKey): PublicKey {
  const [a, b] = sortMints(x, y);
  return pda(seed("pool"), a.toBuffer(), b.toBuffer());
}
const vaultAddress = (pool: PublicKey, mint: PublicKey) =>
  pda(seed("vault"), pool.toBuffer(), mint.toBuffer());
export const lpMintAddress = (pool: PublicKey) => pda(seed("lp_mint"), pool.toBuffer());

const big = (n: BN) => BigInt(n.toString());
const bn = (n: bigint) => new BN(n.toString());

export function reservesFrom(pool: PoolState, mintIn: PublicKey): [bigint, bigint] {
  const [a, b] = [big(pool.reserveA), big(pool.reserveB)];
  return pool.mintA.equals(mintIn) ? [a, b] : [b, a];
}
export const hasMint = (pool: PoolState, mint: PublicKey) =>
  pool.mintA.equals(mint) || pool.mintB.equals(mint);
const otherMint = (pool: PoolState, mint: PublicKey) =>
  pool.mintA.equals(mint) ? pool.mintB : pool.mintA;

export const feesOf = (config: ConfigState): Fees => ({
  lpFeeBps: BigInt(config.params.lpFeeBps),
  protocolFeeBps: BigInt(config.params.protocolFeeBps),
});

/** Best direct or two-hop route, or null if there is none with liquidity. */
export function findRoute(
  pools: Pool[],
  mintIn: PublicKey,
  mintOut: PublicKey,
  amountIn: bigint,
  fees: Fees,
): Route | null {
  const candidates: { pools: Pool[]; mints: PublicKey[] }[] = [];
  for (const first of pools) {
    if (!hasMint(first.state, mintIn)) continue;
    const mid = otherMint(first.state, mintIn);
    if (mid.equals(mintOut)) {
      candidates.push({ pools: [first], mints: [mintIn, mintOut] });
      continue;
    }
    const second = pools.find((p) => hasMint(p.state, mid) && hasMint(p.state, mintOut));
    if (second) candidates.push({ pools: [first, second], mints: [mintIn, mid, mintOut] });
  }

  let best: Route | null = null;
  for (const { pools: hops, mints } of candidates) {
    let amountOut = amountIn;
    let ideal = Number(amountIn);
    hops.forEach((pool, i) => {
      const [reserveIn, reserveOut] = reservesFrom(pool.state, mints[i]!);
      ideal *= Number(reserveOut) / Number(reserveIn);
      amountOut = quoteExactIn(amountOut, reserveIn, reserveOut, fees);
    });
    if (amountOut > (best?.amountOut ?? 0n)) {
      best = { pools: hops, mints, amountIn, amountOut, priceImpact: 1 - Number(amountOut) / ideal };
    }
  }
  return best;
}

/** Vetted X/WSOL pool that prices orders containing neither WSOL nor MSW. */
function volumePoolFor(route: Route, pools: Pool[], msw: PublicKey): Pool | null {
  if (route.mints.some((m) => m.equals(NATIVE_MINT) || m.equals(msw))) return null;
  return (
    pools.find(
      ({ state }) =>
        state.rewardsEnabled &&
        hasMint(state, NATIVE_MINT) &&
        route.mints.some((m) => hasMint(state, m)),
    ) ?? null
  );
}

/**
 * Expected MSW reward at current prices. The program uses the lower of current and
 * time-weighted price, so the payout can be smaller (or zero while the oracle warms up).
 */
export function estimateReward(
  route: Route,
  pools: Pool[],
  config: ConfigState,
  vaultBalance: bigint,
  now = Date.now() / 1000,
): bigint {
  const reference = pools.find((p) => config.referencePool?.equals(p.address));
  if (!reference || !route.pools.every((p) => p.state.rewardsEnabled)) return 0n;
  const [refSol, refMsw] = reservesFrom(reference.state, NATIVE_MINT);
  if (refSol === 0n) return 0n;
  const toMsw = (lamports: bigint) => (lamports * refMsw) / refSol;
  const share = (n: bigint) => (n * BigInt(config.params.rewardBps)) / 10_000n;
  const maxCost = big(config.params.maxTxCostLamports);
  const txCost = NETWORK_FEE_LAMPORTS < maxCost ? NETWORK_FEE_LAMPORTS : maxCost;

  const fees = feesOf(config);
  const amounts = [route.amountIn];
  route.pools.forEach((pool, i) => {
    amounts.push(quoteExactIn(amounts[i]!, ...reservesFrom(pool.state, route.mints[i]!), fees));
  });
  const leg = (mint: PublicKey) => amounts[route.mints.findIndex((m) => m.equals(mint))];

  let reward: bigint;
  const [sol, msw] = [leg(NATIVE_MINT), leg(config.mswMint)];
  if (sol !== undefined) reward = toMsw(share(sol) + txCost);
  else if (msw !== undefined) reward = share(msw) + toMsw(txCost);
  else {
    const volumePool = volumePoolFor(route, pools, config.mswMint);
    if (!volumePool) return 0n;
    const i = route.mints.findIndex((m) => hasMint(volumePool.state, m));
    const [reserve, solReserve] = reservesFrom(volumePool.state, route.mints[i]!);
    if (reserve === 0n) return 0n;
    reward = toMsw(share((amounts[i]! * solReserve) / reserve) + txCost);
  }
  return [reward, remainingToday(config, now), vaultBalance].reduce((a, b) => (a < b ? a : b));
}

export function remainingToday(config: ConfigState, now = Date.now() / 1000): bigint {
  const sameDay = config.rewardDay.toNumber() === Math.floor(now / 86_400);
  const left = big(config.params.dailyRewardCap) - (sameDay ? big(config.rewardsToday) : 0n);
  return left > 0n ? left : 0n;
}

/** Reads state and builds instructions; signing and sending is up to the caller. */
export class MoonSwapClient {
  readonly program: Program<Moonswap>;
  readonly connection: Connection;

  constructor(connection: Connection) {
    this.connection = connection;
    // Instructions are only built, never signed here, hence the provider has no wallet.
    const provider = new AnchorProvider(connection, undefined as never, {});
    this.program = new Program<Moonswap>(idl as Moonswap, provider);
  }

  config = () => this.program.account.config.fetchNullable(CONFIG);

  pool = async (x: PublicKey, y: PublicKey): Promise<Pool | null> => {
    const address = poolAddress(x, y);
    const state = await this.program.account.pool.fetchNullable(address);
    return state && { address, state };
  };

  pools = async (): Promise<Pool[]> =>
    (await this.program.account.pool.all()).map((p) => ({
      address: p.publicKey,
      state: p.account,
    }));

  /** Token info for each mint; unknown mints are left out. */
  async tokens(mints: PublicKey[]): Promise<Token[]> {
    const unique = [...new Map(mints.map((m) => [m.toBase58(), m])).values()];
    const tokens = await Promise.all(
      unique.map(async (mint): Promise<Token | null> => {
        const account = await this.connection.getAccountInfo(mint);
        if (!account) return null;
        if (!account.owner.equals(TOKEN_PROGRAM_ID) && !account.owner.equals(TOKEN_2022_PROGRAM_ID))
          return null;
        const { decimals } = unpackMint(mint, account, account.owner);
        const label = mint.equals(NATIVE_MINT)
          ? { name: "Solana", symbol: "SOL" }
          : await this.label(mint, account.owner);
        return { mint, program: account.owner, decimals, ...label };
      }),
    );
    return tokens.filter((t) => t !== null);
  }

  private async label(mint: PublicKey, program: PublicKey) {
    const address = mint.toBase58();
    const short = `${address.slice(0, 4)}…${address.slice(-4)}`;
    try {
      if (program.equals(TOKEN_2022_PROGRAM_ID)) {
        const meta = await getTokenMetadata(this.connection, mint, "confirmed", program);
        if (meta) return { name: meta.name, symbol: meta.symbol };
      }
      const [key] = PublicKey.findProgramAddressSync(
        [seed("metadata"), METAPLEX_ID.toBuffer(), mint.toBuffer()],
        METAPLEX_ID,
      );
      const data = (await this.connection.getAccountInfo(key))?.data;
      if (data) {
        // key (1) + update authority (32) + mint (32), then name and symbol
        const read = (at: number): [string, number] => {
          const end = at + 4 + data.readUInt32LE(at);
          return [data.toString("utf8", at + 4, end).replace(/\0/g, "").trim(), end];
        };
        const [name, next] = read(65);
        const [symbol] = read(next);
        if (symbol) return { name, symbol };
      }
    } catch {
      // Broken metadata must not hide the token.
    }
    return { name: short, symbol: short };
  }

  /** Balance in base units; for SOL the native balance. */
  async balance(owner: PublicKey, token: Pick<Token, "mint" | "program">): Promise<bigint> {
    if (token.mint.equals(NATIVE_MINT)) return BigInt(await this.connection.getBalance(owner));
    return this.tokenBalance(ata(owner, token));
  }

  async tokenBalance(account: PublicKey): Promise<bigint> {
    const info = await this.connection.getAccountInfo(account);
    return info ? info.data.readBigUInt64LE(64) : 0n;
  }

  async createPool(payer: PublicKey, x: Token, y: Token): Promise<TransactionInstruction[]> {
    const [a] = sortMints(x.mint, y.mint);
    const [tokenA, tokenB] = a.equals(x.mint) ? [x, y] : [y, x];
    const pool = poolAddress(x.mint, y.mint);
    return [
      await this.program.methods
        .createPool()
        .accountsStrict({
          payer,
          pool,
          mintA: tokenA.mint,
          mintB: tokenB.mint,
          vaultA: vaultAddress(pool, tokenA.mint),
          vaultB: vaultAddress(pool, tokenB.mint),
          lpMint: lpMintAddress(pool),
          tokenProgramA: tokenA.program,
          tokenProgramB: tokenB.program,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .instruction(),
    ];
  }

  /** `reserves` are those of x and y the caller saw; both 0n for the first deposit. */
  async addLiquidity(
    user: PublicKey,
    x: Token,
    y: Token,
    amountX: bigint,
    amountY: bigint,
    reserves: [bigint, bigint],
    slippageBps: bigint,
  ): Promise<TransactionInstruction[]> {
    const [a] = sortMints(x.mint, y.mint);
    const flip = !a.equals(x.mint);
    const [tokenA, tokenB] = flip ? [y, x] : [x, y];
    const [amountA, amountB] = flip ? [amountY, amountX] : [amountX, amountY];
    const [reserveA, reserveB] = flip ? [reserves[1], reserves[0]] : reserves;
    // What the pool will actually take at the current ratio.
    let [useA, useB] = [amountA, amountB];
    if (reserveA > 0n) {
      const b = matchingDeposit(amountA, reserveA, reserveB);
      if (b <= amountB) useB = b;
      else useA = matchingDeposit(amountB, reserveB, reserveA);
    }
    const pool = poolAddress(x.mint, y.mint);
    const lp = { mint: lpMintAddress(pool), program: TOKEN_PROGRAM_ID };
    return [
      ...openAccount(user, tokenA, amountA),
      ...openAccount(user, tokenB, amountB),
      ...openAccount(user, lp),
      await this.program.methods
        .addLiquidity(
          bn(amountA),
          bn(amountB),
          bn(withSlippage(useA, slippageBps)),
          bn(withSlippage(useB, slippageBps)),
        )
        .accountsStrict(this.liquidityAccounts(user, tokenA, tokenB))
        .instruction(),
      ...unwrap(user, tokenA, tokenB),
    ];
  }

  async removeLiquidity(
    user: PublicKey,
    x: Token,
    y: Token,
    lpAmount: bigint,
    minX: bigint,
    minY: bigint,
  ): Promise<TransactionInstruction[]> {
    const [a] = sortMints(x.mint, y.mint);
    const flip = !a.equals(x.mint);
    const [tokenA, tokenB] = flip ? [y, x] : [x, y];
    const [minA, minB] = flip ? [minY, minX] : [minX, minY];
    return [
      ...openAccount(user, tokenA),
      ...openAccount(user, tokenB),
      await this.program.methods
        .removeLiquidity(bn(lpAmount), bn(minA), bn(minB))
        .accountsStrict(this.liquidityAccounts(user, tokenA, tokenB))
        .instruction(),
      ...unwrap(user, tokenA, tokenB),
    ];
  }

  private liquidityAccounts(user: PublicKey, a: Token, b: Token) {
    const pool = poolAddress(a.mint, b.mint);
    const lpMint = lpMintAddress(pool);
    return {
      user,
      config: CONFIG,
      pool,
      mintA: a.mint,
      mintB: b.mint,
      vaultA: vaultAddress(pool, a.mint),
      vaultB: vaultAddress(pool, b.mint),
      lpMint,
      userA: ata(user, a),
      userB: ata(user, b),
      userLp: ata(user, { mint: lpMint, program: TOKEN_PROGRAM_ID }),
      tokenProgram: TOKEN_PROGRAM_ID,
      token2022Program: TOKEN_2022_PROGRAM_ID,
    };
  }

  async swap(
    user: PublicKey,
    route: Route,
    tokenIn: Token,
    tokenOut: Token,
    minAmountOut: bigint,
    config: ConfigState,
    pools: Pool[],
    msw: Pick<Token, "mint" | "program">,
  ): Promise<TransactionInstruction[]> {
    const common = {
      user,
      config: CONFIG,
      mintIn: tokenIn.mint,
      mintOut: tokenOut.mint,
      userIn: ata(user, tokenIn),
      userOut: ata(user, tokenOut),
      rewards: {
        referencePool: config.referencePool,
        volumePool: volumePoolFor(route, pools, config.mswMint)?.address ?? null,
        mswMint: config.mswMint,
        rewardVault: REWARD_VAULT,
        userMsw: ata(user, msw),
        instructions: SYSVAR_INSTRUCTIONS_PUBKEY,
      },
      tokenProgram: TOKEN_PROGRAM_ID,
      token2022Program: TOKEN_2022_PROGRAM_ID,
    };
    const [first, second] = route.pools;
    if (!first) throw new Error("empty route");
    const args = [bn(route.amountIn), bn(minAmountOut)] as const;
    const instruction = second
      ? await this.program.methods
          .swapTwoHop(...args)
          .accountsStrict({
            ...common,
            pool1: first.address,
            pool2: second.address,
            mintMid: route.mints[1]!,
            vault1In: vaultAddress(first.address, tokenIn.mint),
            vault1Out: vaultAddress(first.address, route.mints[1]!),
            vault2In: vaultAddress(second.address, route.mints[1]!),
            vault2Out: vaultAddress(second.address, tokenOut.mint),
          })
          .instruction()
      : await this.program.methods
          .swapExactIn(...args)
          .accountsStrict({
            ...common,
            pool: first.address,
            vaultIn: vaultAddress(first.address, tokenIn.mint),
            vaultOut: vaultAddress(first.address, tokenOut.mint),
          })
          .instruction();
    return [
      ComputeBudgetProgram.setComputeUnitLimit({ units: COMPUTE_UNIT_LIMIT }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICRO_LAMPORTS }),
      ...openAccount(user, tokenIn, route.amountIn),
      ...openAccount(user, tokenOut),
      ...(tokenIn.mint.equals(msw.mint) || tokenOut.mint.equals(msw.mint)
        ? []
        : openAccount(user, msw)),
      instruction,
      ...unwrap(user, tokenIn, tokenOut),
    ];
  }

  async collectProtocolFees(payer: PublicKey, x: Token, y: Token, treasury: PublicKey) {
    const [a] = sortMints(x.mint, y.mint);
    const [tokenA, tokenB] = a.equals(x.mint) ? [x, y] : [y, x];
    const pool = poolAddress(x.mint, y.mint);
    const open = (t: Token) =>
      createAssociatedTokenAccountIdempotentInstruction(
        payer,
        ata(treasury, t),
        treasury,
        t.mint,
        t.program,
      );
    return [
      open(tokenA),
      open(tokenB),
      await this.program.methods
        .collectProtocolFees()
        .accountsStrict({
          config: CONFIG,
          pool,
          mintA: tokenA.mint,
          mintB: tokenB.mint,
          vaultA: vaultAddress(pool, tokenA.mint),
          vaultB: vaultAddress(pool, tokenB.mint),
          treasuryA: ata(treasury, tokenA),
          treasuryB: ata(treasury, tokenB),
          tokenProgram: TOKEN_PROGRAM_ID,
          token2022Program: TOKEN_2022_PROGRAM_ID,
        })
        .instruction(),
    ];
  }
}

export function ata(owner: PublicKey, token: Pick<Token, "mint" | "program">): PublicKey {
  // Off-curve owners are allowed so that a multisig can be the treasury.
  return getAssociatedTokenAddressSync(token.mint, owner, true, token.program);
}

/** Creates the token account if needed and wraps `amount` when the token is SOL. */
function openAccount(
  user: PublicKey,
  token: Pick<Token, "mint" | "program">,
  amount = 0n,
): TransactionInstruction[] {
  const account = ata(user, token);
  const ixs = [
    createAssociatedTokenAccountIdempotentInstruction(
      user,
      account,
      user,
      token.mint,
      token.program,
    ),
  ];
  if (token.mint.equals(NATIVE_MINT) && amount > 0n) {
    ixs.push(
      SystemProgram.transfer({ fromPubkey: user, toPubkey: account, lamports: amount }),
      createSyncNativeInstruction(account),
    );
  }
  return ixs;
}

/** Turns all wrapped SOL of the user back into SOL. */
function unwrap(user: PublicKey, ...tokens: Token[]): TransactionInstruction[] {
  const sol = tokens.find((t) => t.mint.equals(NATIVE_MINT));
  return sol ? [createCloseAccountInstruction(ata(user, sol), user, user)] : [];
}

const ERRORS: Record<string, string> = {
  SlippageExceeded: "Der Kurs hat sich über deine Slippage-Toleranz hinaus bewegt.",
  InsufficientLiquidity: "Der Pool hat für diesen Betrag nicht genug Liquidität.",
  UnsupportedMintExtension:
    "Dieser Token nutzt Token-2022-Erweiterungen (z. B. Transfer-Gebühren), die nicht unterstützt werden.",
  ZeroAmount: "Der Betrag muss größer als null sein.",
};

/** Readable message for anything thrown while simulating or sending. */
export function describeError(error: unknown): string {
  const logs = (error as { logs?: string[] } | null)?.logs ?? [];
  const text = [String((error as Error)?.message ?? error), ...logs].join("\n");
  const custom = /custom program error: 0x([0-9a-f]+)/i.exec(text)?.[1];
  const known = idl.errors.find(
    (e) => text.includes(e.name) || (custom && parseInt(custom, 16) === e.code),
  );
  if (known) return ERRORS[known.name] ?? known.msg;
  if (/insufficient (lamports|funds)|no record of a prior credit/i.test(text))
    return "Dein Guthaben reicht nicht aus.";
  if (/user rejected/i.test(text)) return "Transaktion abgelehnt.";
  return text.split("\n")[0]!.slice(0, 200);
}
