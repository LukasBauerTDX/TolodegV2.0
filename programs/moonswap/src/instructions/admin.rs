use crate::{
    constants::*, errors::MoonSwapError, instructions::external::*, market::*, state::*, token,
};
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

pub fn set_pool_features(ctx: Context<AdminPool>, refunds: bool) -> Result<()> {
    ctx.accounts.pool.refunds_enabled = refunds;
    Ok(())
}

/// Permissionless: fees can only ever go to stakers and treasury. The payer advances them in
/// SOL and gets them back in wrapped SOL, so that the treasury never has to unwrap anything.
#[derive(Accounts)]
pub struct CollectProtocolFees<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, token::mint = WSOL_MINT, token::authority = payer)]
    pub payer_sol: Box<InterfaceAccount<'info, TokenAccount>>,
    pub market: MarketAccounts<'info>,
    pub fees: FeeAccounts<'info>,
    pub token_program: Program<'info, Token>,
}

pub fn collect_protocol_fees(ctx: Context<CollectProtocolFees>, max_amount: u64) -> Result<()> {
    let accs = ctx.accounts;
    let amount = accs.market.pool.protocol_fees.min(max_amount);
    require!(amount > 0, MoonSwapError::ZeroAmount);
    accs.market.pool.protocol_fees -= amount;
    accs.market.pay_sol(&accs.payer_sol, amount)?;
    accs.fees
        .collect(&accs.payer, amount, Clock::get()?.unix_timestamp)
}
