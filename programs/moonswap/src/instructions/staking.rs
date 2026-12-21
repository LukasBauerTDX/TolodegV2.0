//! Stake MSW to earn a share of the protocol fees in SOL.

use crate::{constants::*, errors::MoonSwapError, state::*, token};
use anchor_lang::prelude::*;
use anchor_spl::{
    token::Token,
    token_interface::{Mint, TokenAccount, TokenInterface},
};

#[derive(Accounts)]
pub struct CreateStakePool<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = msw_mint)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        init, payer = payer, space = 8 + StakePool::INIT_SPACE, seeds = [STAKE_POOL_SEED], bump,
    )]
    pub stake_pool: Box<Account<'info, StakePool>>,
    pub msw_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(address = WSOL_MINT)]
    pub wsol_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init, payer = payer, seeds = [STAKE_VAULT_SEED], bump,
        token::mint = msw_mint, token::authority = stake_pool,
        token::token_program = mint_token_program,
    )]
    pub stake_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init, payer = payer, seeds = [STAKE_REWARDS_SEED], bump,
        token::mint = wsol_mint, token::authority = stake_pool,
        token::token_program = token_program,
    )]
    pub stake_rewards: Box<InterfaceAccount<'info, TokenAccount>>,
    pub mint_token_program: Interface<'info, TokenInterface>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn create_stake_pool(ctx: Context<CreateStakePool>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    ctx.accounts.stake_pool.set_inner(StakePool {
        total_staked: 0,
        reward_per_token: 0,
        undistributed: 0,
        period_end: now,
        last_update: now,
        bump: ctx.bumps.stake_pool,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct Stake<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = msw_mint)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [STAKE_POOL_SEED], bump = stake_pool.bump)]
    pub stake_pool: Box<Account<'info, StakePool>>,
    #[account(
        init_if_needed, payer = owner, space = 8 + StakeAccount::INIT_SPACE,
        seeds = [STAKE_SEED, owner.key().as_ref()], bump,
    )]
    pub stake: Box<Account<'info, StakeAccount>>,
    pub msw_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, seeds = [STAKE_VAULT_SEED], bump)]
    pub stake_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = msw_mint, token::authority = owner)]
    pub owner_msw: Box<InterfaceAccount<'info, TokenAccount>>,
    pub mint_token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

pub fn stake(ctx: Context<Stake>, amount: u64) -> Result<()> {
    let accs = ctx.accounts;
    require!(amount > 0, MoonSwapError::ZeroAmount);
    // Harmless for an existing account: the address is derived from the signer.
    accs.stake.owner = accs.owner.key();
    accs.stake.bump = ctx.bumps.stake;
    accs.stake_pool.update(Clock::get()?.unix_timestamp)?;
    accs.stake.settle(accs.stake_pool.reward_per_token)?;
    accs.stake.amount += amount;
    accs.stake_pool.total_staked += amount;
    token::transfer(
        &accs.owner_msw,
        &accs.stake_vault,
        &accs.msw_mint,
        accs.owner.to_account_info(),
        amount,
        &[],
    )
}

/// Pays out the rewards earned so far together with `amount` staked MSW, which may be zero.
#[derive(Accounts)]
pub struct Unstake<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump, has_one = msw_mint)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [STAKE_POOL_SEED], bump = stake_pool.bump)]
    pub stake_pool: Box<Account<'info, StakePool>>,
    #[account(mut, has_one = owner)]
    pub stake: Box<Account<'info, StakeAccount>>,
    pub msw_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(address = WSOL_MINT)]
    pub wsol_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, seeds = [STAKE_VAULT_SEED], bump)]
    pub stake_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, seeds = [STAKE_REWARDS_SEED], bump)]
    pub stake_rewards: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = msw_mint, token::authority = owner)]
    pub owner_msw: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = wsol_mint, token::authority = owner)]
    pub owner_sol: Box<InterfaceAccount<'info, TokenAccount>>,
    pub mint_token_program: Interface<'info, TokenInterface>,
    pub token_program: Program<'info, Token>,
}

pub fn unstake(ctx: Context<Unstake>, amount: u64) -> Result<()> {
    let accs = ctx.accounts;
    accs.stake_pool.update(Clock::get()?.unix_timestamp)?;
    accs.stake.settle(accs.stake_pool.reward_per_token)?;
    accs.stake.amount = accs
        .stake
        .amount
        .checked_sub(amount)
        .ok_or(MoonSwapError::InsufficientLiquidity)?;
    accs.stake_pool.total_staked -= amount;
    let reward = std::mem::take(&mut accs.stake.pending);
    let authority = accs.stake_pool.to_account_info();
    let seeds: &[&[&[u8]]] = &[&[STAKE_POOL_SEED, &[accs.stake_pool.bump]]];
    token::transfer(
        &accs.stake_vault,
        &accs.owner_msw,
        &accs.msw_mint,
        authority.clone(),
        amount,
        seeds,
    )?;
    token::transfer(
        &accs.stake_rewards,
        &accs.owner_sol,
        &accs.wsol_mint,
        authority,
        reward,
        seeds,
    )
}
