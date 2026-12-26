use anchor_lang::prelude::*;

pub const BPS_DENOMINATOR: u64 = 10_000;

/// LP shares that are counted in every pool but never minted, exactly like the
/// 1000 wei Uniswap v2 sends to the zero address.
pub const MINIMUM_LIQUIDITY: u64 = 1_000;

// Hard ceilings the admin can never exceed.
pub const MAX_TOTAL_FEE_BPS: u16 = 500;
pub const MIN_PRICE_WINDOW_SECS: u32 = 60;
pub const MAX_PRICE_WINDOW_SECS: u32 = 86_400;

/// Averaging window of the price that triggers stop orders.
pub const STOP_WINDOW_SECS: u32 = 60;
/// Stop orders only execute this close to the averaged price, which limits what can be
/// gained by moving the price right before them.
pub const MAX_PRICE_DEVIATION_BPS: u64 = 500;
/// Prepaid by the owner of an order for whoever executes it; refunded when the owner
/// cancels it.
pub const KEEPER_TIP_LAMPORTS: u64 = 200_000;

/// Fees collected for stakers are paid out evenly over this time, so that staking for just
/// the moment of a payout earns nothing.
pub const STAKE_PERIOD_SECS: i64 = 7 * SECONDS_PER_DAY;

pub const SECONDS_PER_DAY: i64 = 86_400;

pub const WSOL_MINT: Pubkey = pubkey!("So11111111111111111111111111111111111111112");

pub const CONFIG_SEED: &[u8] = b"config";
pub const REWARD_VAULT_SEED: &[u8] = b"reward_vault";
pub const POOL_SEED: &[u8] = b"pool";
pub const VAULT_SEED: &[u8] = b"vault";
pub const LP_MINT_SEED: &[u8] = b"lp_mint";
pub const STAKE_POOL_SEED: &[u8] = b"stake_pool";
pub const STAKE_VAULT_SEED: &[u8] = b"stake_vault";
pub const STAKE_REWARDS_SEED: &[u8] = b"stake_rewards";
pub const STAKE_SEED: &[u8] = b"stake";
pub const REFUND_SEED: &[u8] = b"refund";
pub const ORDER_SEED: &[u8] = b"order";
pub const ESCROW_TOKEN_SEED: &[u8] = b"escrow_token";
pub const ESCROW_SOL_SEED: &[u8] = b"escrow_sol";
