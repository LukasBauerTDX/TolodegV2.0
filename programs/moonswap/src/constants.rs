use anchor_lang::prelude::*;

pub const BPS_DENOMINATOR: u64 = 10_000;

/// LP shares that are counted in every pool but never minted, exactly like the
/// 1000 wei Uniswap v2 sends to the zero address. Lending pools use the same trick.
pub const MINIMUM_LIQUIDITY: u64 = 1_000;

// Hard ceilings the admin can never exceed.
pub const MAX_TOTAL_FEE_BPS: u16 = 500;
pub const MAX_LEVERAGE: u8 = 10;
pub const MIN_PRICE_WINDOW_SECS: u32 = 60;
pub const MAX_PRICE_WINDOW_SECS: u32 = 86_400;

/// Averaging window of the price used for margin health and stop orders.
pub const MARGIN_WINDOW_SECS: u32 = 60;
/// Margin trades and triggers only start this close to the averaged price, which limits
/// what can be gained by moving the price right before them.
pub const MAX_PRICE_DEVIATION_BPS: u64 = 500;
/// A new position must start this far above the maintenance margin.
pub const INITIAL_MARGIN_BUFFER_BPS: u16 = 200;
/// Per pool, borrowed funds may not exceed this share of the matching reserve.
/// Otherwise liquidations could not be absorbed by the pool.
pub const MAX_OPEN_INTEREST_BPS: u64 = 1_000;
pub const LIQUIDATION_BONUS_BPS: u64 = 100;

/// Prepaid by the owner of an order or position for whoever executes it; refunded
/// when the owner closes it themselves.
pub const KEEPER_TIP_LAMPORTS: u64 = 200_000;

/// Fees collected for stakers are paid out evenly over this time, so that staking for just
/// the moment of a payout earns nothing.
pub const STAKE_PERIOD_SECS: i64 = 7 * SECONDS_PER_DAY;

// Borrow rate per year = base + slope * utilization.
pub const BORROW_BASE_BPS: u64 = 500;
pub const BORROW_SLOPE_BPS: u64 = 4_500;
pub const SECONDS_PER_YEAR: u64 = 31_536_000;
pub const SECONDS_PER_DAY: i64 = 86_400;

pub const WSOL_MINT: Pubkey = pubkey!("So11111111111111111111111111111111111111112");

pub const CONFIG_SEED: &[u8] = b"config";
pub const REWARD_VAULT_SEED: &[u8] = b"reward_vault";
pub const POOL_SEED: &[u8] = b"pool";
pub const VAULT_SEED: &[u8] = b"vault";
pub const LP_MINT_SEED: &[u8] = b"lp_mint";
pub const LEND_SEED: &[u8] = b"lend";
pub const LEND_VAULT_SEED: &[u8] = b"lend_vault";
pub const SHARE_MINT_SEED: &[u8] = b"share_mint";
pub const STAKE_POOL_SEED: &[u8] = b"stake_pool";
pub const STAKE_VAULT_SEED: &[u8] = b"stake_vault";
pub const STAKE_REWARDS_SEED: &[u8] = b"stake_rewards";
pub const STAKE_SEED: &[u8] = b"stake";
pub const ORDER_SEED: &[u8] = b"order";
pub const POSITION_SEED: &[u8] = b"position";
pub const ESCROW_TOKEN_SEED: &[u8] = b"escrow_token";
pub const ESCROW_SOL_SEED: &[u8] = b"escrow_sol";
