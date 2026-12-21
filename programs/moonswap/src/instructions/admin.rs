use crate::{constants::*, errors::MoonSwapError, state::*, token};
use anchor_lang::prelude::*;
use anchor_spl::{
    token::Token,
    token_2022::Token2022,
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
        reward_day: 0,
        rewards_today: 0,
        rewards_total: 0,
        bump: ctx.bumps.config,
        reward_vault_bump: ctx.bumps.reward_vault,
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

/// Selects the MSW/WSOL pool as price source for all rewards.
pub fn set_reference_pool(ctx: Context<AdminPool>) -> Result<()> {
    let config = &mut ctx.accounts.config;
    let pool = &ctx.accounts.pool;
    require!(
        pool.contains(&config.msw_mint) && pool.contains(&WSOL_MINT),
        MoonSwapError::InvalidReferencePool
    );
    config.reference_pool = Some(pool.key());
    Ok(())
}

pub fn set_pool_rewards(ctx: Context<AdminPool>, enabled: bool) -> Result<()> {
    ctx.accounts.pool.rewards_enabled = enabled;
    Ok(())
}

/// Permissionless: fees can only ever go to the treasury.
#[derive(Accounts)]
pub struct CollectProtocolFees<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, has_one = mint_a, has_one = mint_b, has_one = vault_a, has_one = vault_b)]
    pub pool: Box<Account<'info, Pool>>,
    pub mint_a: Box<InterfaceAccount<'info, Mint>>,
    pub mint_b: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub vault_a: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub vault_b: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = mint_a, token::authority = config.params.treasury)]
    pub treasury_a: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = mint_b, token::authority = config.params.treasury)]
    pub treasury_b: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub token_2022_program: Program<'info, Token2022>,
}

pub fn collect_protocol_fees(ctx: Context<CollectProtocolFees>) -> Result<()> {
    let accs = ctx.accounts;
    let fees_a = std::mem::take(&mut accs.pool.protocol_fees_a);
    let fees_b = std::mem::take(&mut accs.pool.protocol_fees_b);
    let (mint_a, mint_b, bump) = (accs.pool.mint_a, accs.pool.mint_b, [accs.pool.bump]);
    let seeds: &[&[&[u8]]] = &[&[POOL_SEED, mint_a.as_ref(), mint_b.as_ref(), &bump]];
    let authority = accs.pool.to_account_info();
    token::transfer(
        &accs.vault_a,
        &accs.treasury_a,
        &accs.mint_a,
        authority.clone(),
        fees_a,
        seeds,
    )?;
    token::transfer(
        &accs.vault_b,
        &accs.treasury_b,
        &accs.mint_b,
        authority,
        fees_b,
        seeds,
    )
}
