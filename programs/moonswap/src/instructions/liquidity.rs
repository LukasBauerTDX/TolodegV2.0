use crate::{
    constants::*, errors::MoonSwapError, events::PoolCreated, market::*, math, price::Average,
    state::*, token,
};
use anchor_lang::prelude::*;
use anchor_spl::{
    token::Token,
    token_2022::Token2022,
    token_interface::{self, Burn, Mint, MintTo, TokenAccount, TokenInterface},
};

/// Permissionless, one pool per token, always paired with SOL.
#[derive(Accounts)]
pub struct CreatePool<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        init, payer = payer, space = 8 + Pool::INIT_SPACE,
        seeds = [POOL_SEED, token_mint.key().as_ref()], bump,
    )]
    pub pool: Box<Account<'info, Pool>>,
    #[account(constraint = token_mint.key() != WSOL_MINT @ MoonSwapError::InvalidMint)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(address = WSOL_MINT)]
    pub wsol_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init, payer = payer,
        seeds = [VAULT_SEED, pool.key().as_ref(), token_mint.key().as_ref()], bump,
        token::mint = token_mint, token::authority = pool,
        token::token_program = mint_token_program,
    )]
    pub vault_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init, payer = payer,
        seeds = [VAULT_SEED, pool.key().as_ref(), wsol_mint.key().as_ref()], bump,
        token::mint = wsol_mint, token::authority = pool, token::token_program = token_program,
    )]
    pub vault_sol: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init, payer = payer, seeds = [LP_MINT_SEED, pool.key().as_ref()], bump,
        mint::decimals = 9, mint::authority = pool, mint::token_program = token_program,
    )]
    pub lp_mint: Box<InterfaceAccount<'info, Mint>>,
    pub mint_token_program: Interface<'info, TokenInterface>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn create_pool(ctx: Context<CreatePool>) -> Result<()> {
    let accs = ctx.accounts;
    token::assert_supported_mint(&accs.token_mint.to_account_info())?;
    accs.pool.set_inner(Pool {
        token_mint: accs.token_mint.key(),
        vault_token: accs.vault_token.key(),
        vault_sol: accs.vault_sol.key(),
        lp_mint: accs.lp_mint.key(),
        reserve_token: 0,
        reserve_sol: 0,
        lp_fees: 0,
        protocol_fees: 0,
        slow_price: Average::default(),
        fast_price: Average::default(),
        last_update: 0,
        refunds_enabled: false,
        margin_enabled: false,
        borrowed_sol: 0,
        borrowed_token: 0,
        bump: ctx.bumps.pool,
    });
    emit!(PoolCreated {
        pool: accs.pool.key(),
        token_mint: accs.token_mint.key(),
    });
    Ok(())
}

#[derive(Accounts)]
pub struct ModifyLiquidity<'info> {
    pub user: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    pub market: MarketAccounts<'info>,
    #[account(mut, address = market.pool.lp_mint)]
    pub lp_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, token::mint = market.token_mint, token::authority = user)]
    pub user_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = market.wsol_mint, token::authority = user)]
    pub user_sol: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = lp_mint, token::authority = user)]
    pub user_lp: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub token_2022_program: Program<'info, Token2022>,
}

pub fn add_liquidity(
    ctx: Context<ModifyLiquidity>,
    desired_token: u64,
    desired_sol: u64,
    min_token: u64,
    min_sol: u64,
) -> Result<()> {
    require!(
        desired_token > 0 && desired_sol > 0,
        MoonSwapError::ZeroAmount
    );
    let accs = ctx.accounts;
    let now = Clock::get()?.unix_timestamp;
    let window = accs.config.params.price_window_secs;
    let pool = &mut accs.market.pool;
    pool.update_averages(now, window);

    let (reserve_token, lp_sol) = (pool.reserve_token, pool.lp_sol()?);
    let is_first = reserve_token == 0 && lp_sol == 0;
    let (amount_token, amount_sol, shares) = if is_first {
        let total = math::integer_sqrt(desired_token as u128 * desired_sol as u128);
        (
            desired_token,
            desired_sol,
            total.saturating_sub(MINIMUM_LIQUIDITY),
        )
    } else {
        let (t, s) = math::optimal_deposit(desired_token, desired_sol, reserve_token, lp_sol)?;
        let total = total_shares(&accs.lp_mint)?;
        let shares = math::mul_div(t, total, reserve_token)?.min(math::mul_div(s, total, lp_sol)?);
        (t, s, shares)
    };
    require!(shares > 0, MoonSwapError::InsufficientLiquidity);
    require!(
        amount_token >= min_token && amount_sol >= min_sol,
        MoonSwapError::SlippageExceeded
    );
    pool.reserve_token = reserve_token
        .checked_add(amount_token)
        .ok_or(MoonSwapError::MathOverflow)?;
    // New shares also cover a part of the collected fees, so pay for that part.
    let to_fees = if is_first {
        0
    } else {
        math::mul_div(amount_sol, pool.lp_fees, lp_sol)?
    };
    pool.lp_fees += to_fees;
    pool.reserve_sol = pool
        .reserve_sol
        .checked_add(amount_sol - to_fees)
        .ok_or(MoonSwapError::MathOverflow)?;
    if is_first {
        pool.last_update = now;
        pool.update_averages(now, window);
    }

    let user = accs.user.to_account_info();
    accs.market
        .receive_token(&accs.user_token, user.clone(), amount_token, &[])?;
    accs.market
        .receive_sol(&accs.user_sol, user, amount_sol, &[])?;
    let pool = &accs.market.pool;
    let (mint, bump) = (pool.token_mint, [pool.bump]);
    token_interface::mint_to(
        CpiContext::new_with_signer(
            accs.token_program.key(),
            MintTo {
                mint: accs.lp_mint.to_account_info(),
                to: accs.user_lp.to_account_info(),
                authority: pool.to_account_info(),
            },
            &[&[POOL_SEED, mint.as_ref(), &bump]],
        ),
        shares,
    )
}

pub fn remove_liquidity(
    ctx: Context<ModifyLiquidity>,
    lp_amount: u64,
    min_token: u64,
    min_sol: u64,
) -> Result<()> {
    require!(lp_amount > 0, MoonSwapError::ZeroAmount);
    let accs = ctx.accounts;
    let now = Clock::get()?.unix_timestamp;
    let pool = &mut accs.market.pool;
    pool.update_averages(now, accs.config.params.price_window_secs);

    let total = total_shares(&accs.lp_mint)?;
    let amount_token = math::mul_div(pool.reserve_token, lp_amount, total)?;
    let from_reserve = math::mul_div(pool.reserve_sol, lp_amount, total)?;
    let from_fees = math::mul_div(pool.lp_fees, lp_amount, total)?;
    let amount_sol = from_reserve + from_fees;
    require!(
        amount_token > 0 && from_reserve > 0,
        MoonSwapError::InsufficientLiquidity
    );
    require!(
        amount_token >= min_token && amount_sol >= min_sol,
        MoonSwapError::SlippageExceeded
    );
    pool.reserve_token -= amount_token;
    pool.reserve_sol -= from_reserve;
    pool.lp_fees -= from_fees;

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
    accs.market.pay_token(&accs.user_token, amount_token)?;
    accs.market.pay_sol(&accs.user_sol, amount_sol)
}

fn total_shares(lp_mint: &Mint) -> Result<u64> {
    lp_mint
        .supply
        .checked_add(MINIMUM_LIQUIDITY)
        .ok_or_else(|| error!(MoonSwapError::MathOverflow))
}
