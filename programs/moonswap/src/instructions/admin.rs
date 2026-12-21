use crate::{constants::*, errors::MoonSwapError, market::*, math::mul_div, state::*, token};
use anchor_lang::prelude::*;
use anchor_spl::{
    token::Token,
    token_interface::{Mint, TokenAccount, TokenInterface},
};

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Box<Account<'info, Config>>,
    pub msw_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init, payer = admin, seeds = [REWARD_VAULT_SEED], bump,
        token::mint = msw_mint, token::authority = config, token::token_program = token_program,
    )]
    pub reward_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    // Without this check anyone could front-run the deployer and become admin.
    #[account(constraint = program.programdata_address()? == Some(program_data.key())
        @ MoonSwapError::NotUpgradeAuthority)]
    pub program: Program<'info, crate::program::Moonswap>,
    #[account(constraint = program_data.upgrade_authority_address == Some(admin.key())
        @ MoonSwapError::NotUpgradeAuthority)]
    pub program_data: Box<Account<'info, ProgramData>>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

pub fn initialize(ctx: Context<Initialize>, params: ConfigParams) -> Result<()> {
    params.validate()?;
    let mint = &ctx.accounts.msw_mint;
    require!(
        mint.mint_authority.is_none() && mint.freeze_authority.is_none(),
        MoonSwapError::MintNotFixedSupply
    );
    token::assert_supported_mint(&mint.to_account_info())?;

    ctx.accounts.config.set_inner(Config {
        admin: ctx.accounts.admin.key(),
        pending_admin: None,
        msw_mint: mint.key(),
        reference_pool: None,
        params,
        refund_day: 0,
        refunded_today: 0,
        refunded_total: 0,
        bump: ctx.bumps.config,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump,
        has_one = admin @ MoonSwapError::Unauthorized)]
    pub config: Box<Account<'info, Config>>,
}

pub fn update_config(ctx: Context<AdminOnly>, params: ConfigParams) -> Result<()> {
    params.validate()?;
    ctx.accounts.config.params = params;
    Ok(())
}

pub fn propose_admin(ctx: Context<AdminOnly>, new_admin: Option<Pubkey>) -> Result<()> {
    ctx.accounts.config.pending_admin = new_admin;
    Ok(())
}

#[derive(Accounts)]
pub struct AcceptAdmin<'info> {
    pub new_admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump,
        constraint = config.pending_admin == Some(new_admin.key()) @ MoonSwapError::Unauthorized)]
    pub config: Box<Account<'info, Config>>,
}

pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
    let config = &mut ctx.accounts.config;
    config.admin = ctx.accounts.new_admin.key();
    config.pending_admin = None;
    Ok(())
}

#[derive(Accounts)]
pub struct AdminPool<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump,
        has_one = admin @ MoonSwapError::Unauthorized)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub pool: Box<Account<'info, Pool>>,
}

/// Selects the MSW/SOL pool as price source for all refunds.
pub fn set_reference_pool(ctx: Context<AdminPool>) -> Result<()> {
    let config = &mut ctx.accounts.config;
    let pool = &ctx.accounts.pool;
    require_keys_eq!(
        pool.token_mint,
        config.msw_mint,
        MoonSwapError::InvalidReferencePool
    );
    config.reference_pool = Some(pool.key());
    Ok(())
}

/// Disabling margin only blocks new positions; existing ones can always be closed.
pub fn set_pool_features(ctx: Context<AdminPool>, refunds: bool, margin: bool) -> Result<()> {
    let pool = &mut ctx.accounts.pool;
    pool.refunds_enabled = refunds;
    pool.margin_enabled = margin;
    Ok(())
}

/// Permissionless: fees can only ever go to stakers and treasury.
#[derive(Accounts)]
pub struct CollectProtocolFees<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    pub market: MarketAccounts<'info>,
    #[account(mut, token::mint = WSOL_MINT, token::authority = config.params.treasury)]
    pub treasury_sol: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, seeds = [STAKE_POOL_SEED], bump = stake_pool.bump)]
    pub stake_pool: Box<Account<'info, StakePool>>,
    #[account(mut, seeds = [STAKE_REWARDS_SEED], bump)]
    pub stake_rewards: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

pub fn collect_protocol_fees(ctx: Context<CollectProtocolFees>) -> Result<()> {
    let accs = ctx.accounts;
    let fees = std::mem::take(&mut accs.market.pool.protocol_fees);
    let share = accs.config.params.staker_share_bps as u64;
    let for_stakers = mul_div(fees, share, BPS_DENOMINATOR)?;
    accs.stake_pool
        .add_rewards(for_stakers, Clock::get()?.unix_timestamp)?;
    accs.market.pay_sol(&accs.stake_rewards, for_stakers)?;
    accs.market.pay_sol(&accs.treasury_sol, fees - for_stakers)
}
