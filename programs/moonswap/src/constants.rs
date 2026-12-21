use anchor_lang::prelude::*;

pub const BPS_DENOMINATOR: u64 = 10_000;

/// LP shares that are counted in every pool but never minted, exactly like the
/// 1000 wei Uniswap v2 sends to the zero address.
pub const MINIMUM_LIQUIDITY: u64 = 1_000;

/// Hard ceilings the admin can never exceed.
pub const MAX_TOTAL_FEE_BPS: u16 = 500;
pub const MAX_REWARD_BPS: u16 = 500;
pub const MAX_TX_COST_LAMPORTS: u64 = 10_000_000;
pub const MIN_TWAP_WINDOW_SECS: i64 = 60;
pub const MAX_TWAP_WINDOW_SECS: i64 = 86_400;

pub const BASE_FEE_LAMPORTS: u64 = 5_000;
/// Compute unit limit the runtime grants an instruction when none is requested.
pub const DEFAULT_COMPUTE_UNIT_LIMIT: u32 = 200_000;
pub const SECONDS_PER_DAY: i64 = 86_400;

pub const WSOL_MINT: Pubkey = pubkey!("So11111111111111111111111111111111111111112");

#[constant]
pub const CONFIG_SEED: &[u8] = b"config";
#[constant]
pub const REWARD_VAULT_SEED: &[u8] = b"reward_vault";
#[constant]
pub const POOL_SEED: &[u8] = b"pool";
#[constant]
pub const VAULT_SEED: &[u8] = b"vault";
#[constant]
pub const LP_MINT_SEED: &[u8] = b"lp_mint";
