//! MoonSwap: a Uniswap-v2-style AMM for Solana that rewards every order in an
//! approved pool with MSW (network fee + a share of the order volume).

pub mod constants;
pub mod errors;
pub mod events;
pub mod instructions;
pub mod math;
pub mod oracle;
pub mod rewards;
pub mod state;
pub mod token;

use anchor_lang::prelude::*;
use instructions::*;
use state::ConfigParams;

declare_id!("EGGtDwQGuB6KnJT4sDst7yxPNB89yA1t3jBwTMcBpQNF");

#[program]
pub mod moonswap {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>, params: ConfigParams) -> Result<()> {
        instructions::initialize(ctx, params)
    }

    pub fn update_config(ctx: Context<AdminOnly>, params: ConfigParams) -> Result<()> {
        instructions::update_config(ctx, params)
    }

    pub fn propose_admin(ctx: Context<AdminOnly>, new_admin: Option<Pubkey>) -> Result<()> {
        instructions::propose_admin(ctx, new_admin)
    }

    pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
        instructions::accept_admin(ctx)
    }

    pub fn set_reference_pool(ctx: Context<AdminPool>) -> Result<()> {
        instructions::set_reference_pool(ctx)
    }

    pub fn set_pool_rewards(ctx: Context<AdminPool>, enabled: bool) -> Result<()> {
        instructions::set_pool_rewards(ctx, enabled)
    }

    pub fn collect_protocol_fees(ctx: Context<CollectProtocolFees>) -> Result<()> {
        instructions::collect_protocol_fees(ctx)
    }

    pub fn create_pool(ctx: Context<CreatePool>) -> Result<()> {
        instructions::create_pool(ctx)
    }

    pub fn add_liquidity(
        ctx: Context<ModifyLiquidity>,
        desired_a: u64,
        desired_b: u64,
        min_a: u64,
        min_b: u64,
    ) -> Result<()> {
        instructions::add_liquidity(ctx, desired_a, desired_b, min_a, min_b)
    }

    pub fn remove_liquidity(
        ctx: Context<ModifyLiquidity>,
        lp_amount: u64,
        min_a: u64,
        min_b: u64,
    ) -> Result<()> {
        instructions::remove_liquidity(ctx, lp_amount, min_a, min_b)
    }

    pub fn swap_exact_in(ctx: Context<Swap>, amount_in: u64, min_amount_out: u64) -> Result<()> {
        instructions::swap_exact_in(ctx, amount_in, min_amount_out)
    }

    pub fn swap_exact_out(ctx: Context<Swap>, amount_out: u64, max_amount_in: u64) -> Result<()> {
        instructions::swap_exact_out(ctx, amount_out, max_amount_in)
    }

    pub fn swap_two_hop(ctx: Context<TwoHop>, amount_in: u64, min_amount_out: u64) -> Result<()> {
        instructions::swap_two_hop(ctx, amount_in, min_amount_out)
    }
}
