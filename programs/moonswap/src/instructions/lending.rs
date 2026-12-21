//! Lending pools fund the margin trades. Depositors receive share tokens whose value
//! grows with the interest paid by traders, and carry the risk of bad debt.

use crate::{constants::*, errors::MoonSwapError, state::*, token};
use anchor_lang::prelude::*;
use anchor_spl::{
    token::Token,
    token_2022::Token2022,
    token_interface::{self, Burn, Mint, MintTo, TokenAccount, TokenInterface},
};

#[derive(Accounts)]
pub struct CreateLendPool<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        init, payer = payer, space = 8 + LendPool::INIT_SPACE,
        seeds = [LEND_SEED, mint.key().as_ref()], bump,
    )]
    pub lend_pool: Box<Account<'info, LendPool>>,
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init, payer = payer, seeds = [LEND_VAULT_SEED, lend_pool.key().as_ref()], bump,
        token::mint = mint, token::authority = lend_pool,
        token::token_program = mint_token_program,
    )]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init, payer = payer, seeds = [SHARE_MINT_SEED, lend_pool.key().as_ref()], bump,
        mint::decimals = mint.decimals, mint::authority = lend_pool,
        mint::token_program = token_program,
    )]
    pub share_mint: Box<InterfaceAccount<'info, Mint>>,
    pub mint_token_program: Interface<'info, TokenInterface>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn create_lend_pool(ctx: Context<CreateLendPool>) -> Result<()> {
    let accs = ctx.accounts;
    token::assert_supported_mint(&accs.mint.to_account_info())?;
    accs.lend_pool.set_inner(LendPool {
        mint: accs.mint.key(),
        vault: accs.vault.key(),
        share_mint: accs.share_mint.key(),
        cash: 0,
        debt: 0,
        debt_shares: 0,
        last_accrual: Clock::get()?.unix_timestamp,
        bump: ctx.bumps.lend_pool,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct Lend<'info> {
    pub user: Signer<'info>,
    #[account(mut, has_one = mint, has_one = vault, has_one = share_mint)]
    pub lend_pool: Box<Account<'info, LendPool>>,
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub share_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, token::mint = mint, token::authority = user)]
    pub user_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = share_mint, token::authority = user)]
    pub user_shares: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub token_2022_program: Program<'info, Token2022>,
}

pub fn lend(ctx: Context<Lend>, amount: u64) -> Result<()> {
    let accs = ctx.accounts;
    accs.lend_pool.accrue(Clock::get()?.unix_timestamp)?;
    let shares = accs
        .lend_pool
        .shares_for_deposit(amount, accs.share_mint.supply)?;
    require!(shares > 0, MoonSwapError::ZeroAmount);
    accs.lend_pool.cash = accs
        .lend_pool
        .cash
        .checked_add(amount)
        .ok_or(MoonSwapError::MathOverflow)?;
    token::transfer(
        &accs.user_token,
        &accs.vault,
        &accs.mint,
        accs.user.to_account_info(),
        amount,
        &[],
    )?;
    let (mint, bump) = (accs.lend_pool.mint, [accs.lend_pool.bump]);
    token_interface::mint_to(
        CpiContext::new_with_signer(
            accs.token_program.key(),
            MintTo {
                mint: accs.share_mint.to_account_info(),
                to: accs.user_shares.to_account_info(),
                authority: accs.lend_pool.to_account_info(),
            },
            &[&[LEND_SEED, mint.as_ref(), &bump]],
        ),
        shares,
    )
}

/// Fails while too much of the pool is lent out.
pub fn withdraw(ctx: Context<Lend>, shares: u64) -> Result<()> {
    let accs = ctx.accounts;
    accs.lend_pool.accrue(Clock::get()?.unix_timestamp)?;
    let amount = accs
        .lend_pool
        .amount_for_shares(shares, accs.share_mint.supply)?;
    require!(amount > 0, MoonSwapError::ZeroAmount);
    accs.lend_pool.cash = accs
        .lend_pool
        .cash
        .checked_sub(amount)
        .ok_or(MoonSwapError::InsufficientLiquidity)?;
    token_interface::burn(
        CpiContext::new(
            accs.token_program.key(),
            Burn {
                mint: accs.share_mint.to_account_info(),
                from: accs.user_shares.to_account_info(),
                authority: accs.user.to_account_info(),
            },
        ),
        shares,
    )?;
    pay_from_lend_pool(
        &accs.lend_pool,
        &accs.vault,
        &accs.user_token,
        &accs.mint,
        amount,
    )
}

pub fn pay_from_lend_pool<'info>(
    lend_pool: &Account<'info, LendPool>,
    vault: &InterfaceAccount<'info, TokenAccount>,
    to: &InterfaceAccount<'info, TokenAccount>,
    mint: &InterfaceAccount<'info, Mint>,
    amount: u64,
) -> Result<()> {
    let (key, bump) = (lend_pool.mint, [lend_pool.bump]);
    token::transfer(
        vault,
        to,
        mint,
        lend_pool.to_account_info(),
        amount,
        &[&[LEND_SEED, key.as_ref(), &bump]],
    )
}
