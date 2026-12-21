use crate::{
    constants::*,
    errors::MoonSwapError,
    events::{LiquidityAdded, LiquidityRemoved},
    math,
    state::*,
    token,
};
use anchor_lang::prelude::*;
use anchor_spl::{
    token::Token,
    token_2022::Token2022,
    token_interface::{self, Burn, Mint, MintTo, TokenAccount},
};

#[derive(Accounts)]
pub struct ModifyLiquidity<'info> {
    pub user: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, has_one = mint_a, has_one = mint_b, has_one = vault_a, has_one = vault_b,
        has_one = lp_mint)]
    pub pool: Box<Account<'info, Pool>>,
    pub mint_a: Box<InterfaceAccount<'info, Mint>>,
    pub mint_b: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub vault_a: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub vault_b: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub lp_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, token::mint = mint_a, token::authority = user)]
    pub user_a: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = mint_b, token::authority = user)]
    pub user_b: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = lp_mint, token::authority = user)]
    pub user_lp: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub token_2022_program: Program<'info, Token2022>,
}

pub fn add_liquidity(
    ctx: Context<ModifyLiquidity>,
    desired_a: u64,
    desired_b: u64,
    min_a: u64,
    min_b: u64,
) -> Result<()> {
    require!(desired_a > 0 && desired_b > 0, MoonSwapError::ZeroAmount);
    let accs = ctx.accounts;
    let now = Clock::get()?.unix_timestamp;
    accs.pool
        .update_oracle(now, accs.config.params.twap_window_secs);

    let (reserve_a, reserve_b) = (accs.pool.reserve_a, accs.pool.reserve_b);
    let (amount_a, amount_b, shares) = if reserve_a == 0 && reserve_b == 0 {
        let total = math::integer_sqrt(desired_a as u128 * desired_b as u128);
        let shares = total.saturating_sub(MINIMUM_LIQUIDITY);
        (desired_a, desired_b, shares)
    } else {
        let (a, b) = math::optimal_deposit(desired_a, desired_b, reserve_a, reserve_b)?;
        let total = total_shares(&accs.lp_mint)?;
        let shares = math::mul_div(a, total, reserve_a)?.min(math::mul_div(b, total, reserve_b)?);
        (a, b, shares)
    };
    require!(shares > 0, MoonSwapError::InsufficientLiquidity);
    require!(
        amount_a >= min_a && amount_b >= min_b,
        MoonSwapError::SlippageExceeded
    );

    accs.pool.reserve_a = reserve_a
        .checked_add(amount_a)
        .ok_or(MoonSwapError::MathOverflow)?;
    accs.pool.reserve_b = reserve_b
        .checked_add(amount_b)
        .ok_or(MoonSwapError::MathOverflow)?;

    let user = accs.user.to_account_info();
    token::transfer(
        &accs.user_a,
        &accs.vault_a,
        &accs.mint_a,
        user.clone(),
        amount_a,
        &[],
    )?;
    token::transfer(
        &accs.user_b,
        &accs.vault_b,
        &accs.mint_b,
        user,
        amount_b,
        &[],
    )?;

    let (mint_a, mint_b, bump) = (accs.pool.mint_a, accs.pool.mint_b, [accs.pool.bump]);
    token_interface::mint_to(
        CpiContext::new_with_signer(
            accs.token_program.key(),
            MintTo {
                mint: accs.lp_mint.to_account_info(),
                to: accs.user_lp.to_account_info(),
                authority: accs.pool.to_account_info(),
            },
            &[&[POOL_SEED, mint_a.as_ref(), mint_b.as_ref(), &bump]],
        ),
        shares,
    )?;

    emit!(LiquidityAdded {
        pool: accs.pool.key(),
        user: accs.user.key(),
        amount_a,
        amount_b,
        lp_minted: shares,
    });
    Ok(())
}

pub fn remove_liquidity(
    ctx: Context<ModifyLiquidity>,
    lp_amount: u64,
    min_a: u64,
    min_b: u64,
) -> Result<()> {
    require!(lp_amount > 0, MoonSwapError::ZeroAmount);
    let accs = ctx.accounts;
    let now = Clock::get()?.unix_timestamp;
    accs.pool
        .update_oracle(now, accs.config.params.twap_window_secs);

    let total = total_shares(&accs.lp_mint)?;
    let amount_a = math::mul_div(accs.pool.reserve_a, lp_amount, total)?;
    let amount_b = math::mul_div(accs.pool.reserve_b, lp_amount, total)?;
    require!(
        amount_a > 0 && amount_b > 0,
        MoonSwapError::InsufficientLiquidity
    );
    require!(
        amount_a >= min_a && amount_b >= min_b,
        MoonSwapError::SlippageExceeded
    );

    // Burning first also proves that the user really owns `lp_amount` shares.
    token_interface::burn(
        CpiContext::new(
            accs.token_program.key(),
            Burn {
                mint: accs.lp_mint.to_account_info(),
                from: accs.user_lp.to_account_info(),
                authority: accs.user.to_account_info(),
            },
        ),
        lp_amount,
    )?;
    accs.pool.reserve_a = accs
        .pool
        .reserve_a
        .checked_sub(amount_a)
        .ok_or(MoonSwapError::MathOverflow)?;
    accs.pool.reserve_b = accs
        .pool
        .reserve_b
        .checked_sub(amount_b)
        .ok_or(MoonSwapError::MathOverflow)?;

    let (mint_a, mint_b, bump) = (accs.pool.mint_a, accs.pool.mint_b, [accs.pool.bump]);
    let seeds: &[&[&[u8]]] = &[&[POOL_SEED, mint_a.as_ref(), mint_b.as_ref(), &bump]];
    let authority = accs.pool.to_account_info();
    token::transfer(
        &accs.vault_a,
        &accs.user_a,
        &accs.mint_a,
        authority.clone(),
        amount_a,
        seeds,
    )?;
    token::transfer(
        &accs.vault_b,
        &accs.user_b,
        &accs.mint_b,
        authority,
        amount_b,
        seeds,
    )?;

    emit!(LiquidityRemoved {
        pool: accs.pool.key(),
        user: accs.user.key(),
        amount_a,
        amount_b,
        lp_burned: lp_amount,
    });
    Ok(())
}

fn total_shares(lp_mint: &Mint) -> Result<u64> {
    lp_mint
        .supply
        .checked_add(MINIMUM_LIQUIDITY)
        .ok_or_else(|| error!(MoonSwapError::MathOverflow))
}
