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
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import BN from "bn.js";
import idl from "../idl/moonswap.json" with { type: "json" };
import type { Moonswap } from "../idl/moonswap.ts";
import {
  Q64,
  lamportsToTokens,
  matchingDeposit,
  quoteExactIn,
  solForTokens,
  spotPrice,
  tokensToLamports,
  withSlippage,
  type Quote,
  type Reserves,
} from "./math.ts";

export type ConfigState = IdlAccounts<Moonswap>["config"];
export type ConfigParams = IdlTypes<Moonswap>["configParams"];
type Accounts = IdlAccounts<Moonswap>;

export interface Keyed<T> {
  address: PublicKey;
  state: T;
}
export type Pool = Keyed<Accounts["pool"]>;
export type Order = Keyed<Accounts["order"]>;
export type Position = Keyed<Accounts["position"]>;
export type LendPool = Keyed<Accounts["lendPool"]>;
export type StakePool = Accounts["stakePool"];
export type StakeAccount = Accounts["stakeAccount"];

export interface Token {
  mint: PublicKey;
  program: PublicKey;
  decimals: number;
  symbol: string;
  name: string;
}
type TokenRef = Pick<Token, "mint" | "program">;

export const SOL: Token = {
  mint: NATIVE_MINT,
  program: TOKEN_PROGRAM_ID,
  decimals: 9,
  symbol: "SOL",
  name: "Solana",
};

export const PROGRAM_ID = new PublicKey(idl.address);
const METAPLEX_ID = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const COMPUTE_UNIT_LIMIT = 250_000;
/** Routes of 0x can pass through several exchanges. */
const EXTERNAL_COMPUTE_UNIT_LIMIT = 1_000_000;
const PRIORITY_MICRO_LAMPORTS = 10_000;
/** Base fee plus priority fee of a transaction built here. */
const networkFee = (units: number) => 5_000n + BigInt((units * PRIORITY_MICRO_LAMPORTS) / 1_000_000);
export const NETWORK_FEE_LAMPORTS = networkFee(COMPUTE_UNIT_LIMIT);
export const EXTERNAL_NETWORK_FEE_LAMPORTS = networkFee(EXTERNAL_COMPUTE_UNIT_LIMIT);

// See programs/moonswap/src/constants.rs
export const MIN_COLLATERAL = 10_000_000n;
export const MAX_OPEN_INTEREST_BPS = 1_000n;
const BORROW_BASE = 0.05;
const BORROW_SLOPE = 0.45;
const SECONDS_PER_YEAR = 31_536_000;
const MINIMUM_LIQUIDITY = 1_000n;

const seed = (s: string) => Buffer.from(s);
const pda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
const u64 = (n: bigint) => {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64LE(n);
  return buffer;
};

export const CONFIG = pda(seed("config"));
export const REWARD_VAULT = pda(seed("reward_vault"));
export const poolAddress = (token: PublicKey) => pda(seed("pool"), token.toBuffer());
const vaultAddress = (pool: PublicKey, mint: PublicKey) =>
  pda(seed("vault"), pool.toBuffer(), mint.toBuffer());
export const lpMintAddress = (pool: PublicKey) => pda(seed("lp_mint"), pool.toBuffer());
export const lendPoolAddress = (mint: PublicKey) => pda(seed("lend"), mint.toBuffer());
const lendVaultAddress = (mint: PublicKey) =>
  pda(seed("lend_vault"), lendPoolAddress(mint).toBuffer());
export const shareMintAddress = (mint: PublicKey) =>
  pda(seed("share_mint"), lendPoolAddress(mint).toBuffer());
const STAKE_POOL = pda(seed("stake_pool"));
const STAKE_VAULT = pda(seed("stake_vault"));
export const STAKE_REWARDS = pda(seed("stake_rewards"));
const stakeAddress = (owner: PublicKey) => pda(seed("stake"), owner.toBuffer());
const orderAddress = (owner: PublicKey, id: bigint) =>
  pda(seed("order"), owner.toBuffer(), u64(id));
const positionAddress = (owner: PublicKey, id: bigint) =>
  pda(seed("position"), owner.toBuffer(), u64(id));
const escrows = (account: PublicKey) => ({
  escrowToken: pda(seed("escrow_token"), account.toBuffer()),
  escrowSol: pda(seed("escrow_sol"), account.toBuffer()),
});

export const big = (n: BN) => BigInt(n.toString());
const bn = (n: bigint) => new BN(n.toString());
/** Unique per owner is enough. */
const newId = () => BigInt(Date.now()) * 1_000n + BigInt(Math.floor(Math.random() * 1_000));

export function ata(owner: PublicKey, token: TokenRef): PublicKey {
  // Off-curve owners are allowed so that a multisig can be the treasury.
  return getAssociatedTokenAddressSync(token.mint, owner, true, token.program);
}

// --- calculations -----------------------------------------------------------

export const reservesOf = (pool: Pool): Reserves => ({
  sol: big(pool.state.reserveSol),
  token: big(pool.state.reserveToken),
});
export const feeBps = (config: ConfigState) =>
  BigInt(config.params.lpFeeBps + config.params.protocolFeeBps);

/** Q64.64 price at which an order would be filled. */
export const limitPrice = ({ state: o }: Order) => {
  const [paid, wanted] = [big(o.amountIn), big(o.minAmountOut)];
  const [sol, tokens] = o.isBuy ? [paid, wanted] : [wanted, paid];
  return tokens > 0n ? (sol * Q64) / tokens : 0n;
};

export function remainingToday(config: ConfigState, now = Date.now() / 1000): bigint {
  const sameDay = config.refundDay.toNumber() === Math.floor(now / 86_400);
  const left = big(config.params.dailyRefundCap) - (sameDay ? big(config.refundedToday) : 0n);
  return left > 0n ? left : 0n;
}

/**
 * MSW that comes back for a fee of `fee` lamports at the current price. The program uses
 * the higher of current and averaged MSW price, so the payout can be slightly smaller.
 */
export function estimateRefund(
  fee: bigint,
  /** Null for trades through 0x, which always earn a refund. */
  pool: Pool | null,
  pools: Pool[],
  config: ConfigState,
  vaultBalance: bigint,
): bigint {
  const reference = pools.find((p) => config.referencePool?.equals(p.address));
  if (!reference || (pool && !pool.state.refundsEnabled)) return 0n;
  const lamports = (fee * BigInt(config.params.refundBps)) / 10_000n;
  const price = [spotPrice(reservesOf(reference)), big(reference.state.slowPrice[0])];
  const msw = lamportsToTokens(lamports, price[0]! > price[1]! ? price[0]! : price[1]!);
  return [msw, remainingToday(config), vaultBalance].reduce((a, b) => (a < b ? a : b));
}

/** Fee for a trade worth `lamports`, fee included. Rounded up like in the program. */
export const feeOf = (lamports: bigint, config: ConfigState) =>
  (lamports * feeBps(config) + 9_999n) / 10_000n;

/** token -> SOL -> token */
export function quoteTwoHop(from: Pool, to: Pool, amountIn: bigint, fee: bigint) {
  const first = quoteExactIn(false, amountIn, reservesOf(from), fee);
  const second = first && quoteExactIn(true, first.sol, reservesOf(to), fee);
  return second && { first, second };
}

export function lendStats({ state }: LendPool) {
  const [cash, debt] = [big(state.cash), big(state.debt)];
  const utilization = cash + debt > 0n ? Number(debt) / Number(cash + debt) : 0;
  const borrowRate = BORROW_BASE + BORROW_SLOPE * utilization;
  return { cash, debt, utilization, borrowRate, supplyRate: borrowRate * utilization };
}
export const sharesToAmount = (pool: LendPool, shares: bigint, supply: bigint) =>
  (shares * (big(pool.state.cash) + big(pool.state.debt) + 1n)) / (supply + MINIMUM_LIQUIDITY);

/** Lamports that stakers receive per second right now. */
export function stakeRewardRate(pool: StakePool, now = Date.now() / 1000): number {
  const left = pool.periodEnd.toNumber() - pool.lastUpdate.toNumber();
  if (left <= 0 || (now >= pool.periodEnd.toNumber() && !pool.totalStaked.isZero())) return 0;
  return Number(big(pool.undistributed)) / left;
}
/** Lamports a staker could claim now; mirrors `StakePool::update` and `settle`. */
export function claimable(pool: StakePool, stake: StakeAccount, now = Date.now() / 1000): bigint {
  const total = big(pool.totalStaked);
  const left = BigInt(pool.periodEnd.sub(pool.lastUpdate).toString());
  const elapsed = BigInt(Math.max(0, Math.floor(now) - pool.lastUpdate.toNumber()));
  const waiting = big(pool.undistributed);
  const released = elapsed >= left ? waiting : (waiting * elapsed) / left;
  const perToken = big(pool.rewardPerToken) + (total > 0n ? (released << 64n) / total : 0n);
  return big(stake.pending) + (((perToken - big(stake.rewardPerToken)) * big(stake.amount)) >> 64n);
}

export interface PositionView {
  /** Position size in SOL at the current price. */
  value: bigint;
  debt: bigint;
  /** What closing now would pay out, price impact and fee included; can be negative. */
  equity: bigint;
  pnl: bigint;
  leverage: number;
  /** Q64.64 */
  entryPrice: bigint;
  liquidationPrice: bigint;
  isLiquidatable: boolean;
}

export function viewPosition(
  { state: p }: Position,
  pool: Pool,
  lend: LendPool,
  config: ConfigState,
  averagePrice = big(pool.state.fastPrice[0]),
  now = Date.now() / 1000,
): PositionView {
  const elapsed = Math.max(0, now - lend.state.lastAccrual.toNumber());
  const interest = 1 + (lendStats(lend).borrowRate * elapsed) / SECONDS_PER_YEAR;
  const totalDebt = BigInt(Math.ceil(Number(big(lend.state.debt)) * interest));
  const totalShares = big(lend.state.debtShares);
  const debt = totalShares > 0n ? (big(p.debtShares) * totalDebt) / totalShares + 1n : 0n;

  const reserves = reservesOf(pool);
  const spot = spotPrice(reserves);
  const held = big(p.held);
  const margin = BigInt(config.params.maintenanceMarginBps);
  const fee = feeBps(config);
  const value = tokensToLamports(p.isLong ? held : debt, spot);
  const closing = p.isLong
    ? (quoteExactIn(false, held, reserves, fee)?.sol ?? 0n) - debt
    : held - (solForTokens(debt, reserves, fee) ?? held);
  const collateral = big(p.collateral);

  const isBelow = (price: bigint) => {
    const notional = tokensToLamports(p.isLong ? held : debt, price);
    const equity = p.isLong ? notional - debt : held - notional;
    return equity <= 0n || equity * 10_000n < notional * margin;
  };
  const sol = p.isLong ? debt : held;
  const tokens = p.isLong ? held : debt;
  const factor = p.isLong ? 10_000n - margin : 10_000n + margin;
  return {
    value,
    debt,
    equity: closing,
    pnl: closing - collateral,
    leverage: Number(big(p.entrySol)) / Number(collateral),
    entryPrice: spotPrice({ sol: big(p.entrySol), token: big(p.entryToken) }),
    liquidationPrice: tokens > 0n ? (sol * (1n << 64n) * 10_000n) / (tokens * factor) : 0n,
    isLiquidatable: isBelow(spot) && isBelow(averagePrice),
  };
}

/** Whether a price (Q64.64) has reached the take profit or stop loss of a position. */
export function isTriggered({ state: p }: Position, price: bigint): boolean {
  const [profit, loss] = [big(p.takeProfit), big(p.stopLoss)];
  const [up, down] = p.isLong ? [profit, loss] : [loss, profit];
  return (up > 0n && price >= up) || (down > 0n && price <= down);
}

// --- client -----------------------------------------------------------------

/** Reads state and builds instructions; signing and sending is up to the caller. */
export class MoonSwapClient {
  readonly program: Program<Moonswap>;
  readonly connection: Connection;

  constructor(connection: Connection) {
    this.connection = connection;
    // Instructions are only built, never signed here, hence the provider has no wallet.
    const provider = new AnchorProvider(connection, undefined as never, {
      commitment: "confirmed",
    });
    this.program = new Program<Moonswap>(idl as Moonswap, provider);
  }

  config = () => this.program.account.config.fetchNullable(CONFIG);

  pool = async (token: PublicKey): Promise<Pool | null> => {
    const address = poolAddress(token);
    const state = await this.program.account.pool.fetchNullable(address);
    return state && { address, state };
  };
  pools = async (): Promise<Pool[]> => keyed(await this.program.account.pool.all());
  /** Reports every change of a pool as it happens. Returns a function that stops it. */
  watchPools(onChange: (pool: Pool) => void): () => void {
    const { accounts } = this.program.coder;
    const id = this.connection.onProgramAccountChange(
      PROGRAM_ID,
      ({ accountId, accountInfo }) =>
        onChange({ address: accountId, state: accounts.decode("pool", accountInfo.data) }),
      { commitment: "confirmed", filters: [{ memcmp: accounts.memcmp("pool") }] },
    );
    return () => void this.connection.removeProgramAccountChangeListener(id);
  }
  lendPools = async (): Promise<LendPool[]> => keyed(await this.program.account.lendPool.all());
  stakePool = () => this.program.account.stakePool.fetchNullable(STAKE_POOL);
  stakeOf = (owner: PublicKey) =>
    this.program.account.stakeAccount.fetchNullable(stakeAddress(owner));
  /** All orders, or those of one owner. */
  orders = async (owner?: PublicKey): Promise<Order[]> =>
    keyed(await this.program.account.order.all(ownedBy(owner)));
  positions = async (owner?: PublicKey): Promise<Position[]> =>
    keyed(await this.program.account.position.all(ownedBy(owner)));

  /** Token info for each mint; unknown mints are left out. */
  async tokens(mints: PublicKey[]): Promise<Token[]> {
    const unique = [...new Map(mints.map((m) => [m.toBase58(), m])).values()];
    const tokens = await Promise.all(
      unique.map(async (mint): Promise<Token | null> => {
        if (mint.equals(NATIVE_MINT)) return SOL;
        const account = await this.connection.getAccountInfo(mint);
        if (!account) return null;
        if (!account.owner.equals(TOKEN_PROGRAM_ID) && !account.owner.equals(TOKEN_2022_PROGRAM_ID))
          return null;
        const { decimals } = unpackMint(mint, account, account.owner);
        const label = await this.label(mint, account.owner);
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
  async balance(owner: PublicKey, token: TokenRef): Promise<bigint> {
    if (token.mint.equals(NATIVE_MINT)) return BigInt(await this.connection.getBalance(owner));
    return this.tokenBalance(ata(owner, token));
  }

  async tokenBalance(account: PublicKey): Promise<bigint> {
    const info = await this.connection.getAccountInfo(account);
    return info ? info.data.readBigUInt64LE(64) : 0n;
  }

  async supply(mint: PublicKey): Promise<bigint> {
    return BigInt((await this.connection.getTokenSupply(mint)).value.amount);
  }

  // --- pools

  private market(token: PublicKey) {
    const pool = poolAddress(token);
    return {
      pool,
      tokenMint: token,
      wsolMint: NATIVE_MINT,
      vaultToken: vaultAddress(pool, token),
      vaultSol: vaultAddress(pool, NATIVE_MINT),
    };
  }

  private refunds(config: ConfigState, traderMsw: PublicKey | null) {
    return {
      referencePool: config.referencePool,
      mswMint: config.mswMint,
      rewardVault: REWARD_VAULT,
      traderMsw,
    };
  }

  async createPool(payer: PublicKey, token: Token): Promise<TransactionInstruction[]> {
    const { pool, ...market } = this.market(token.mint);
    return [
      await this.program.methods
        .createPool()
        .accountsStrict({
          payer,
          pool,
          ...market,
          lpMint: lpMintAddress(pool),
          mintTokenProgram: token.program,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .instruction(),
    ];
  }

  private liquidityAccounts(user: PublicKey, token: Token) {
    const market = this.market(token.mint);
    const lpMint = lpMintAddress(market.pool);
    return {
      user,
      config: CONFIG,
      market,
      lpMint,
      userToken: ata(user, token),
      userSol: ata(user, SOL),
      userLp: ata(user, { mint: lpMint, program: TOKEN_PROGRAM_ID }),
      ...PROGRAMS,
    };
  }

  /** `pool` is what the caller saw; null for the first deposit. */
  async addLiquidity(
    user: PublicKey,
    token: Token,
    tokens: bigint,
    lamports: bigint,
    pool: Pool | null,
    slippageBps: bigint,
  ): Promise<TransactionInstruction[]> {
    // What the pool will actually take at the current ratio.
    let [useTokens, useSol] = [tokens, lamports];
    if (pool && !pool.state.reserveToken.isZero()) {
      const [reserve, sol] = lpReserves(pool);
      const needed = matchingDeposit(tokens, reserve, sol);
      if (needed <= lamports) useSol = needed;
      else useTokens = matchingDeposit(lamports, sol, reserve);
    }
    const lp = { mint: lpMintAddress(poolAddress(token.mint)), program: TOKEN_PROGRAM_ID };
    return [
      openAccount(user, token),
      ...wrapSol(user, lamports),
      openAccount(user, lp),
      await this.program.methods
        .addLiquidity(
          bn(tokens),
          bn(lamports),
          bn(withSlippage(useTokens, slippageBps)),
          bn(withSlippage(useSol, slippageBps)),
        )
        .accountsStrict(this.liquidityAccounts(user, token))
        .instruction(),
      unwrapSol(user),
    ];
  }

  async removeLiquidity(
    user: PublicKey,
    token: Token,
    lpAmount: bigint,
    minTokens: bigint,
    minSol: bigint,
  ): Promise<TransactionInstruction[]> {
    return [
      openAccount(user, token),
      openAccount(user, SOL),
      await this.program.methods
        .removeLiquidity(bn(lpAmount), bn(minTokens), bn(minSol))
        .accountsStrict(this.liquidityAccounts(user, token))
        .instruction(),
      unwrapSol(user),
    ];
  }

  async collectProtocolFees(payer: PublicKey, token: PublicKey, treasury: PublicKey) {
    return [
      openAccount(payer, SOL, treasury),
      await this.program.methods
        .collectProtocolFees()
        .accountsStrict({
          config: CONFIG,
          market: this.market(token),
          treasurySol: ata(treasury, SOL),
          stakePool: STAKE_POOL,
          stakeRewards: STAKE_REWARDS,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .instruction(),
    ];
  }

  // --- staking

  async createStakePool(payer: PublicKey, msw: Token): Promise<TransactionInstruction[]> {
    return [
      await this.program.methods
        .createStakePool()
        .accountsStrict({
          payer,
          config: CONFIG,
          stakePool: STAKE_POOL,
          mswMint: msw.mint,
          wsolMint: NATIVE_MINT,
          stakeVault: STAKE_VAULT,
          stakeRewards: STAKE_REWARDS,
          mintTokenProgram: msw.program,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .instruction(),
    ];
  }

  async stake(owner: PublicKey, msw: Token, amount: bigint): Promise<TransactionInstruction[]> {
    return [
      await this.program.methods
        .stake(bn(amount))
        .accountsStrict({
          owner,
          config: CONFIG,
          stakePool: STAKE_POOL,
          stake: stakeAddress(owner),
          mswMint: msw.mint,
          stakeVault: STAKE_VAULT,
          ownerMsw: ata(owner, msw),
          mintTokenProgram: msw.program,
          systemProgram: SystemProgram.programId,
        })
        .instruction(),
    ];
  }

  /** Also pays out all rewards; amount 0n only claims them. */
  async unstake(owner: PublicKey, msw: Token, amount: bigint): Promise<TransactionInstruction[]> {
    return [
      openAccount(owner, msw),
      openAccount(owner, SOL),
      await this.program.methods
        .unstake(bn(amount))
        .accountsStrict({
          owner,
          config: CONFIG,
          stakePool: STAKE_POOL,
          stake: stakeAddress(owner),
          mswMint: msw.mint,
          wsolMint: NATIVE_MINT,
          stakeVault: STAKE_VAULT,
          stakeRewards: STAKE_REWARDS,
          ownerMsw: ata(owner, msw),
          ownerSol: ata(owner, SOL),
          mintTokenProgram: msw.program,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .instruction(),
      unwrapSol(owner),
    ];
  }

  // --- spot

  /** Market order; `quote` is what the user saw. */
  async swap(
    user: PublicKey,
    token: Token,
    isBuy: boolean,
    quote: Quote,
    slippageBps: bigint,
    config: ConfigState,
    msw: Token,
  ): Promise<TransactionInstruction[]> {
    const [amountIn, amountOut] = isBuy ? [quote.sol, quote.token] : [quote.token, quote.sol];
    return [
      ...computeBudget(),
      openAccount(user, token),
      ...(isBuy ? wrapSol(user, amountIn) : [openAccount(user, SOL)]),
      openAccount(user, msw),
      await this.program.methods
        .swapExactIn(isBuy, bn(amountIn), bn(withSlippage(amountOut, slippageBps)))
        .accountsStrict({
          user,
          config: CONFIG,
          market: this.market(token.mint),
          userToken: ata(user, token),
          userSol: ata(user, SOL),
          refunds: this.refunds(config, ata(user, msw)),
          ...PROGRAMS,
        })
        .instruction(),
      unwrapSol(user),
    ];
  }

  async swapTwoHop(
    user: PublicKey,
    from: Token,
    to: Token,
    amountIn: bigint,
    minAmountOut: bigint,
    config: ConfigState,
    msw: Token,
  ): Promise<TransactionInstruction[]> {
    const { pool: poolOut, tokenMint, vaultToken, vaultSol } = this.market(to.mint);
    return [
      ...computeBudget(),
      openAccount(user, to),
      openAccount(user, msw),
      await this.program.methods
        .swapTwoHop(bn(amountIn), bn(minAmountOut))
        .accountsStrict({
          user,
          config: CONFIG,
          market: this.market(from.mint),
          poolOut,
          tokenMint,
          vaultToken,
          vaultSol,
          userIn: ata(user, from),
          userOut: ata(user, to),
          refunds: this.refunds(config, ata(user, msw)),
          ...PROGRAMS,
        })
        .instruction(),
    ];
  }

  // --- limit and stop orders

  /**
   * `stopPrice` 0n makes it a plain limit order. Without `hasPool` only outside liquidity can
   * fill the order.
   */
  async placeOrder(
    owner: PublicKey,
    token: Token,
    isBuy: boolean,
    amountIn: bigint,
    minAmountOut: bigint,
    stopPrice: bigint,
    msw: Token,
    hasPool = true,
  ): Promise<TransactionInstruction[]> {
    const id = newId();
    const order = orderAddress(owner, id);
    return [
      ...computeBudget(),
      // The keeper needs these accounts to deliver tokens and the MSW refund.
      openAccount(owner, token),
      openAccount(owner, msw),
      ...(isBuy ? wrapSol(owner, amountIn) : []),
      await this.program.methods
        .placeOrder(bn(id), isBuy, bn(amountIn), bn(minAmountOut), bn(stopPrice))
        .accountsStrict({
          owner,
          pool: hasPool ? poolAddress(token.mint) : null,
          order,
          tokenMint: token.mint,
          wsolMint: NATIVE_MINT,
          ownerInput: ata(owner, isBuy ? SOL : token),
          ...escrows(order),
          mintTokenProgram: token.program,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .instruction(),
      ...(isBuy ? [unwrapSol(owner)] : []),
    ];
  }

  async cancelOrder(order: Order, token: Token): Promise<TransactionInstruction[]> {
    const { owner } = order.state;
    return [
      openAccount(owner, token),
      await this.program.methods
        .cancelOrder()
        .accountsStrict({
          owner,
          order: order.address,
          tokenMint: token.mint,
          ...escrows(order.address),
          ownerToken: ata(owner, token),
          ...PROGRAMS,
        })
        .instruction(),
    ];
  }

  async executeOrder(
    keeper: PublicKey,
    order: Order,
    token: Token,
    config: ConfigState,
    msw: Token,
  ): Promise<TransactionInstruction[]> {
    const { owner } = order.state;
    return [
      ...computeBudget(),
      await this.program.methods
        .executeOrder()
        .accountsStrict({
          keeper,
          owner,
          config: CONFIG,
          market: this.market(token.mint),
          order: order.address,
          ...escrows(order.address),
          ownerToken: ata(owner, token),
          refunds: this.refunds(config, await this.existing(ata(owner, msw))),
          ...PROGRAMS,
        })
        .instruction(),
    ];
  }

  // --- outside liquidity

  private feeAccounts(config: ConfigState) {
    return {
      config: CONFIG,
      stakePool: STAKE_POOL,
      stakeRewards: STAKE_REWARDS,
      treasury: config.params.treasury,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    };
  }

  /**
   * Accounts that transactions with outside liquidity have in common. An address lookup
   * table with them leaves room for the route.
   */
  commonAccounts = (config: ConfigState): PublicKey[] => {
    return [
      ...Object.values(this.feeAccounts(config)),
      ...(config.referencePool ? [config.referencePool] : []),
      config.mswMint,
      REWARD_VAULT,
      TOKEN_2022_PROGRAM_ID,
      NATIVE_MINT,
    ];
  };

  /** A swap through 0x together with its trading fee, which is refunded in MSW. */
  async externalSwap(
    user: PublicKey,
    route: TransactionInstruction[],
    fee: bigint,
    config: ConfigState,
    msw: Token,
  ): Promise<TransactionInstruction[]> {
    return [
      ...computeBudget(EXTERNAL_COMPUTE_UNIT_LIMIT),
      ...route,
      // Afterwards, so that the proceeds of a sale can pay for it.
      openAccount(user, msw),
      await this.program.methods
        .payFee(bn(fee))
        .accountsStrict({
          payer: user,
          fees: this.feeAccounts(config),
          refunds: this.refunds(config, ata(user, msw)),
          token2022Program: TOKEN_2022_PROGRAM_ID,
        })
        .instruction(),
    ];
  }

  /**
   * Completes an order with a swap in the same transaction. Buys swap first and deliver the
   * tokens; sells are paid out first and the received tokens are swapped afterwards.
   */
  async fillOrder(
    keeper: PublicKey,
    order: Order,
    token: Token,
    amountOut: bigint,
    route: TransactionInstruction[],
    config: ConfigState,
    msw: Token,
  ): Promise<TransactionInstruction[]> {
    const { owner, isBuy } = order.state;
    const fill = await this.program.methods
      .fillOrder(bn(amountOut))
      .accountsStrict({
        keeper,
        owner,
        order: order.address,
        tokenMint: token.mint,
        ...escrows(order.address),
        ownerToken: ata(owner, token),
        keeperToken: ata(keeper, token),
        fees: this.feeAccounts(config),
        refunds: this.refunds(config, await this.existing(ata(owner, msw))),
        token2022Program: TOKEN_2022_PROGRAM_ID,
      })
      .instruction();
    return [
      ...computeBudget(EXTERNAL_COMPUTE_UNIT_LIMIT),
      ...(isBuy ? [...route, fill] : [openAccount(keeper, token), fill, ...route]),
    ];
  }

  private async existing(address: PublicKey): Promise<PublicKey | null> {
    return (await this.connection.getAccountInfo(address)) ? address : null;
  }

  // --- lending

  async createLendPool(payer: PublicKey, token: Token): Promise<TransactionInstruction[]> {
    return [
      await this.program.methods
        .createLendPool()
        .accountsStrict({
          payer,
          lendPool: lendPoolAddress(token.mint),
          mint: token.mint,
          vault: lendVaultAddress(token.mint),
          shareMint: shareMintAddress(token.mint),
          mintTokenProgram: token.program,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .instruction(),
    ];
  }

  private lendAccounts(user: PublicKey, token: Token) {
    const shareMint = shareMintAddress(token.mint);
    return {
      user,
      lendPool: lendPoolAddress(token.mint),
      mint: token.mint,
      vault: lendVaultAddress(token.mint),
      shareMint,
      userToken: ata(user, token),
      userShares: ata(user, { mint: shareMint, program: TOKEN_PROGRAM_ID }),
      ...PROGRAMS,
    };
  }

  async lend(user: PublicKey, token: Token, amount: bigint): Promise<TransactionInstruction[]> {
    const isSol = token.mint.equals(NATIVE_MINT);
    return [
      ...(isSol ? wrapSol(user, amount) : []),
      openAccount(user, { mint: shareMintAddress(token.mint), program: TOKEN_PROGRAM_ID }),
      await this.program.methods
        .lend(bn(amount))
        .accountsStrict(this.lendAccounts(user, token))
        .instruction(),
      ...(isSol ? [unwrapSol(user)] : []),
    ];
  }

  async withdraw(user: PublicKey, token: Token, shares: bigint): Promise<TransactionInstruction[]> {
    return [
      openAccount(user, token),
      await this.program.methods
        .withdraw(bn(shares))
        .accountsStrict(this.lendAccounts(user, token))
        .instruction(),
      ...(token.mint.equals(NATIVE_MINT) ? [unwrapSol(user)] : []),
    ];
  }

  // --- margin

  async openPosition(
    owner: PublicKey,
    token: Token,
    params: {
      isLong: boolean;
      collateral: bigint;
      borrow: bigint;
      minAmountOut: bigint;
      takeProfit: bigint;
      stopLoss: bigint;
    },
    config: ConfigState,
    msw: Token,
  ): Promise<TransactionInstruction[]> {
    const id = newId();
    const position = positionAddress(owner, id);
    const borrowed = params.isLong ? NATIVE_MINT : token.mint;
    return [
      ...computeBudget(),
      ...wrapSol(owner, params.collateral),
      openAccount(owner, msw),
      await this.program.methods
        .openPosition({
          id: bn(id),
          isLong: params.isLong,
          collateral: bn(params.collateral),
          borrow: bn(params.borrow),
          minAmountOut: bn(params.minAmountOut),
          takeProfit: bn(params.takeProfit),
          stopLoss: bn(params.stopLoss),
        })
        .accountsStrict({
          owner,
          config: CONFIG,
          market: this.market(token.mint),
          tokenMint: token.mint,
          wsolMint: NATIVE_MINT,
          position,
          ownerSol: ata(owner, SOL),
          ...escrows(position),
          lendPool: lendPoolAddress(borrowed),
          vault: lendVaultAddress(borrowed),
          refunds: this.refunds(config, ata(owner, msw)),
          mintTokenProgram: token.program,
          ...PROGRAMS,
          systemProgram: SystemProgram.programId,
        })
        .instruction(),
      unwrapSol(owner),
    ];
  }

  async setTriggers(position: Position, takeProfit: bigint, stopLoss: bigint) {
    return [
      await this.program.methods
        .setTriggers(bn(takeProfit), bn(stopLoss))
        .accountsStrict({ owner: position.state.owner, position: position.address })
        .instruction(),
    ];
  }

  /** `authority` is the owner, or a keeper for liquidations and triggers. */
  async closePosition(
    authority: PublicKey,
    position: Position,
    token: Token,
    minPayout: bigint,
    config: ConfigState,
    msw: Token,
  ): Promise<TransactionInstruction[]> {
    const { owner, isLong } = position.state;
    const borrowed = isLong ? NATIVE_MINT : token.mint;
    return [
      ...computeBudget(),
      await this.program.methods
        .closePosition(bn(minPayout))
        .accountsStrict({
          authority,
          owner,
          config: CONFIG,
          market: this.market(token.mint),
          position: position.address,
          ...escrows(position.address),
          lendPool: lendPoolAddress(borrowed),
          vault: lendVaultAddress(borrowed),
          refunds: this.refunds(config, await this.existing(ata(owner, msw))),
          ...PROGRAMS,
        })
        .instruction(),
    ];
  }
}

/** Token and SOL side of a pool as seen by liquidity providers (collected fees included). */
export const lpReserves = ({ state }: Pool): [bigint, bigint] => [
  big(state.reserveToken),
  big(state.reserveSol) + big(state.lpFees),
];

const PROGRAMS = { tokenProgram: TOKEN_PROGRAM_ID, token2022Program: TOKEN_2022_PROGRAM_ID };

const keyed = <T>(accounts: { publicKey: PublicKey; account: T }[]): Keyed<T>[] =>
  accounts.map(({ publicKey, account }) => ({ address: publicKey, state: account }));
/** The owner is the first field after the 8 byte account discriminator. */
const ownedBy = (owner?: PublicKey) =>
  owner ? [{ memcmp: { offset: 8, bytes: owner.toBase58() } }] : [];

const computeBudget = (units = COMPUTE_UNIT_LIMIT) => [
  ComputeBudgetProgram.setComputeUnitLimit({ units }),
  ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICRO_LAMPORTS }),
];

const openAccount = (payer: PublicKey, token: TokenRef, owner = payer) =>
  createAssociatedTokenAccountIdempotentInstruction(
    payer,
    ata(owner, token),
    owner,
    token.mint,
    token.program,
  );

const wrapSol = (user: PublicKey, lamports: bigint): TransactionInstruction[] => [
  openAccount(user, SOL),
  SystemProgram.transfer({ fromPubkey: user, toPubkey: ata(user, SOL), lamports }),
  createSyncNativeInstruction(ata(user, SOL)),
];

/** Turns all wrapped SOL of the user back into SOL. */
const unwrapSol = (user: PublicKey) => createCloseAccountInstruction(ata(user, SOL), user, user);

const ERRORS: Record<string, string> = {
  SlippageExceeded: "The price moved beyond your slippage tolerance.",
  InsufficientLiquidity: "There is not enough liquidity for this amount.",
  LeverageTooHigh: "The leverage is too high for this position size.",
  OpenInterestExceeded: "The margin limit of this market is reached.",
  PriceDeviation:
    "The price is moving fast right now. Try again in about a minute.",
  StopNeedsPool: "Stop orders are not available for this market.",
  MarginDisabled: "Margin trading is not enabled for this market.",
  UnsupportedMintExtension:
    "This token uses Token-2022 extensions (such as transfer fees) that are not supported.",
  ZeroAmount: "The amount must be greater than zero.",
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
    return "Your balance is too low.";
  if (/too large|encoding overruns/i.test(text))
    return "This route does not fit into one transaction. Try a different amount.";
  if (text.startsWith('{"InstructionError'))
    return "The blockchain would reject this transaction. Please try again in a moment.";
  if (/user rejected/i.test(text)) return "Request rejected in the wallet.";
  return text.split("\n")[0]!.slice(0, 200);
}
