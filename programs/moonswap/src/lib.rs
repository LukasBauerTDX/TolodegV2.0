//! MoonSwap: refunds trading fees, which are paid in SOL, in its own token MSW. Trades use
//! liquidity from outside or constant-product TOKEN/SOL pools of the program itself.

pub mod constants;
pub mod errors;
pub mod events;
pub mod instructions;
pub mod market;
pub mod math;
pub mod price;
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

    pub fn set_pool_features(ctx: Context<AdminPool>, refunds: bool) -> Result<()> {
        instructions::set_pool_features(ctx, refunds)
    }

    pub fn collect_protocol_fees(ctx: Context<CollectProtocolFees>, max_amount: u64) -> Result<()> {
        instructions::collect_protocol_fees(ctx, max_amount)
    }

    pub fn create_stake_pool(ctx: Context<CreateStakePool>) -> Result<()> {
        instructions::create_stake_pool(ctx)
    }

    pub fn stake(ctx: Context<Stake>, amount: u64) -> Result<()> {
        instructions::stake(ctx, amount)
    }

    pub fn unstake(ctx: Context<Unstake>, amount: u64) -> Result<()> {
        instructions::unstake(ctx, amount)
    }

    pub fn create_pool(ctx: Context<CreatePool>) -> Result<()> {
        instructions::create_pool(ctx)
    }

    pub fn add_liquidity(
        ctx: Context<ModifyLiquidity>,
        desired_token: u64,
        desired_sol: u64,
        min_token: u64,
        min_sol: u64,
    ) -> Result<()> {
        instructions::add_liquidity(ctx, desired_token, desired_sol, min_token, min_sol)
    }

    pub fn remove_liquidity(
        ctx: Context<ModifyLiquidity>,
        lp_amount: u64,
        min_token: u64,
        min_sol: u64,
    ) -> Result<()> {
        instructions::remove_liquidity(ctx, lp_amount, min_token, min_sol)
    }

    pub fn swap_exact_in(
        ctx: Context<Swap>,
        is_buy: bool,
        amount_in: u64,
        min_amount_out: u64,
    ) -> Result<()> {
        instructions::swap_exact_in(ctx, is_buy, amount_in, min_amount_out)
    }

    pub fn swap_exact_out(
        ctx: Context<Swap>,
        is_buy: bool,
        amount_out: u64,
        max_amount_in: u64,
    ) -> Result<()> {
        instructions::swap_exact_out(ctx, is_buy, amount_out, max_amount_in)
    }

    pub fn place_order(
        ctx: Context<PlaceOrder>,
        id: u64,
        is_buy: bool,
        amount_in: u64,
        min_amount_out: u64,
        stop_price: u128,
    ) -> Result<()> {
        instructions::place_order(ctx, id, is_buy, amount_in, min_amount_out, stop_price)
    }

    pub fn cancel_order(ctx: Context<CancelOrder>) -> Result<()> {
        instructions::cancel_order(ctx)
    }

    pub fn execute_order(ctx: Context<ExecuteOrder>) -> Result<()> {
        instructions::execute_order(ctx)
    }

    pub fn fill_order(ctx: Context<FillOrder>, amount_out: u64) -> Result<()> {
        instructions::fill_order(ctx, amount_out)
    }

    pub fn claim_refund(ctx: Context<ClaimRefund>, total_fee: u64) -> Result<()> {
        instructions::claim_refund(ctx, total_fee)
    }
}
