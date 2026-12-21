//! Isolated margin trading on top of the spot pools: real borrowed funds, real trades.

use crate::{
    constants::*,
    errors::MoonSwapError,
    events::{PositionClosed, TradeKind},
    instructions::{lending::pay_from_lend_pool, orders::prepay_tip},
    market::*,
    math::{self, Amount},
    price,
    state::*,
    token,
};
use anchor_lang::prelude::*;
use anchor_spl::{
    token::Token,
    token_2022::Token2022,
    token_interface::{Mint, TokenAccount, TokenInterface},
};

/// Smaller positions would not be worth liquidating.
pub const MIN_COLLATERAL_LAMPORTS: u64 = 10_000_000;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy)]
pub struct OpenParams {
    pub id: u64,
    pub is_long: bool,
    /// Own lamports.
    pub collateral: u64,
    /// Lamports (long) or tokens (short) to borrow.
    pub borrow: u64,
    /// Least tokens bought (long) or lamports received (short).
    pub min_amount_out: u64,
    pub take_profit: u128,
    pub stop_loss: u128,
}

#[derive(Accounts)]
#[instruction(params: OpenParams)]
pub struct OpenPosition<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    pub market: MarketAccounts<'info>,
    // Anchor can only initialize token accounts for mints at the top level.
    #[account(address = market.pool.token_mint)]
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(address = WSOL_MINT)]
    pub wsol_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init, payer = owner, space = 8 + Position::INIT_SPACE,
        seeds = [POSITION_SEED, owner.key().as_ref(), &params.id.to_le_bytes()], bump,
    )]
    pub position: Box<Account<'info, Position>>,
    #[account(mut, token::mint = market.wsol_mint, token::authority = owner)]
    pub owner_sol: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init, payer = owner, seeds = [ESCROW_TOKEN_SEED, position.key().as_ref()], bump,
        token::mint = token_mint, token::authority = position,
        token::token_program = mint_token_program,
    )]
    pub escrow_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init, payer = owner, seeds = [ESCROW_SOL_SEED, position.key().as_ref()], bump,
        token::mint = wsol_mint, token::authority = position,
        token::token_program = token_program,
    )]
    pub escrow_sol: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, has_one = vault @ MoonSwapError::InvalidMint,
        constraint = lend_pool.mint == borrowed_mint(params.is_long, &market.pool)
            @ MoonSwapError::InvalidMint)]
    pub lend_pool: Box<Account<'info, LendPool>>,
    #[account(mut)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    pub refunds: RefundAccounts<'info>,
    pub mint_token_program: Interface<'info, TokenInterface>,
    pub token_program: Program<'info, Token>,
    pub token_2022_program: Program<'info, Token2022>,
    pub system_program: Program<'info, System>,
}

fn borrowed_mint(is_long: bool, pool: &Pool) -> Pubkey {
    if is_long {
        WSOL_MINT
    } else {
        pool.token_mint
    }
}

pub fn open_position(ctx: Context<OpenPosition>, p: OpenParams) -> Result<()> {
    let accs = ctx.accounts;
    let now = Clock::get()?.unix_timestamp;
    let config = accs.config.params;
    let (owner_key, pool_key) = (accs.owner.key(), accs.market.pool.key());
    require!(
        p.collateral >= MIN_COLLATERAL_LAMPORTS && p.borrow > 0,
        MoonSwapError::ZeroAmount
    );
    let pool = &mut accs.market.pool;
    require!(pool.margin_enabled, MoonSwapError::MarginDisabled);
    pool.update_averages(now, config.price_window_secs);
    pool.require_stable_price()?;

    // Size limits, measured before the trade moves the price.
    let max_notional = p.collateral as u128 * config.max_leverage as u128;
    let (notional, borrowed, reserve) = if p.is_long {
        pool.borrowed_sol = add(pool.borrowed_sol, p.borrow)?;
        (
            add(p.collateral, p.borrow)?,
            pool.borrowed_sol,
            pool.reserve_sol,
        )
    } else {
        pool.borrowed_token = add(pool.borrowed_token, p.borrow)?;
        (
            price::to_lamports(p.borrow, pool.spot_price()),
            pool.borrowed_token,
            pool.reserve_token,
        )
    };
    require!(
        notional as u128 <= max_notional,
        MoonSwapError::LeverageTooHigh
    );
    require!(
        borrowed <= math::mul_div(reserve, MAX_OPEN_INTEREST_BPS, BPS_DENOMINATOR)?,
        MoonSwapError::OpenInterestExceeded
    );

    accs.lend_pool.accrue(now)?;
    let debt_shares = accs.lend_pool.borrow(p.borrow)?;
    let input = if p.is_long { notional } else { p.borrow };
    let quote = pool.trade(
        pool_key,
        owner_key,
        TradeKind::OpenPosition,
        p.is_long,
        Amount::ExactIn(input),
        &config,
        now,
    )?;
    let (output, held) = if p.is_long {
        (quote.token, quote.token)
    } else {
        (quote.sol, add(quote.sol, p.collateral)?)
    };
    require!(output >= p.min_amount_out, MoonSwapError::SlippageExceeded);

    accs.position.set_inner(Position {
        owner: owner_key,
        pool: pool_key,
        id: p.id,
        is_long: p.is_long,
        collateral: p.collateral,
        held,
        debt_shares,
        principal: p.borrow,
        entry_sol: quote.sol,
        entry_token: quote.token,
        take_profit: p.take_profit,
        stop_loss: p.stop_loss,
        opened_at: now,
        bump: ctx.bumps.position,
    });
    // Checked before and after the price impact of the trade itself.
    let debt = accs.lend_pool.debt_of(debt_shares)?;
    let margin = config.maintenance_margin_bps + INITIAL_MARGIN_BUFFER_BPS;
    for price in [pool.fast_price.0, pool.spot_price()] {
        require!(
            !accs.position.is_below_margin(debt, price, margin),
            MoonSwapError::LeverageTooHigh
        );
    }

    let owner = accs.owner.to_account_info();
    if p.is_long {
        accs.market
            .receive_sol(&accs.owner_sol, owner, p.collateral, &[])?;
        pay_from_lend_pool(
            &accs.lend_pool,
            &accs.vault,
            &accs.market.vault_sol,
            &accs.market.wsol_mint,
            p.borrow,
        )?;
        accs.market.pay_token(&accs.escrow_token, quote.token)?;
    } else {
        token::transfer(
            &accs.owner_sol,
            &accs.escrow_sol,
            &accs.market.wsol_mint,
            owner,
            p.collateral,
            &[],
        )?;
        pay_from_lend_pool(
            &accs.lend_pool,
            &accs.vault,
            &accs.market.vault_token,
            &accs.market.token_mint,
            p.borrow,
        )?;
        accs.market.pay_sol(&accs.escrow_sol, quote.sol)?;
    }
    prepay_tip(&accs.owner, accs.position.to_account_info())?;
    if accs.market.pool.refunds_enabled {
        accs.refunds
            .refund(&mut accs.config, &owner_key, quote.fee, now)?;
    }
    Ok(())
}

fn add(a: u64, b: u64) -> Result<u64> {
    a.checked_add(b)
        .ok_or_else(|| error!(MoonSwapError::MathOverflow))
}

#[derive(Accounts)]
pub struct SetTriggers<'info> {
    pub owner: Signer<'info>,
    #[account(mut, has_one = owner)]
    pub position: Box<Account<'info, Position>>,
}

pub fn set_triggers(ctx: Context<SetTriggers>, take_profit: u128, stop_loss: u128) -> Result<()> {
    ctx.accounts.position.take_profit = take_profit;
    ctx.accounts.position.stop_loss = stop_loss;
    Ok(())
}

#[derive(Accounts)]
pub struct ClosePosition<'info> {
    /// The owner, or anyone once the position is liquidatable or a trigger is reached.
    #[account(mut)]
    pub authority: Signer<'info>,
    /// CHECK: only receives lamports; must be the position's owner.
    #[account(mut, address = position.owner)]
    pub owner: UncheckedAccount<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    pub market: MarketAccounts<'info>,
    #[account(mut, constraint = position.pool == market.pool.key() @ MoonSwapError::InvalidMint,
        close = owner)]
    pub position: Box<Account<'info, Position>>,
    #[account(mut, seeds = [ESCROW_TOKEN_SEED, position.key().as_ref()], bump)]
    pub escrow_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, seeds = [ESCROW_SOL_SEED, position.key().as_ref()], bump)]
    pub escrow_sol: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, has_one = vault @ MoonSwapError::InvalidMint,
        constraint = lend_pool.mint == borrowed_mint(position.is_long, &market.pool)
            @ MoonSwapError::InvalidMint)]
    pub lend_pool: Box<Account<'info, LendPool>>,
    #[account(mut)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    pub refunds: RefundAccounts<'info>,
    pub token_program: Program<'info, Token>,
    pub token_2022_program: Program<'info, Token2022>,
}

/// `min_payout` protects the owner's own closes from slippage and is ignored for keepers,
/// whose executions are bound to the averaged price instead.
pub fn close_position(ctx: Context<ClosePosition>, min_payout: u64) -> Result<()> {
    let accs = ctx.accounts;
    let now = Clock::get()?.unix_timestamp;
    let params = accs.config.params;
    let (owner, pool_key) = (accs.position.owner, accs.market.pool.key());
    let by_owner = accs.authority.key() == owner;
    let pool = &mut accs.market.pool;
    let position = &accs.position;
    pool.update_averages(now, params.price_window_secs);
    accs.lend_pool.accrue(now)?;
    let debt = accs.lend_pool.debt_of(position.debt_shares)?;

    let mut liquidated = false;
    if !by_owner {
        let average = pool.fast_price.0;
        liquidated = [average, pool.spot_price()]
            .into_iter()
            .all(|price| position.is_below_margin(debt, price, params.maintenance_margin_bps));
        require!(
            liquidated || position.is_triggered(average),
            MoonSwapError::TriggerNotReached
        );
        pool.require_stable_price()?;
    }

    // Sell all tokens (long), or buy back as much of the debt as the SOL allows (short).
    let amount = if position.is_long {
        Amount::ExactIn(position.held)
    } else {
        match math::quote_buy(
            Amount::ExactOut(debt),
            pool.reserve_sol,
            pool.reserve_token,
            params.fees(),
        ) {
            Ok(quote) if quote.sol <= position.held => Amount::ExactOut(debt),
            _ => Amount::ExactIn(position.held),
        }
    };
    let kind = if liquidated {
        TradeKind::Liquidation
    } else {
        TradeKind::ClosePosition
    };
    let quote = pool.trade(
        pool_key,
        owner,
        kind,
        !position.is_long,
        amount,
        &params,
        now,
    )?;
    let (repaid, remaining) = if position.is_long {
        let repaid = quote.sol.min(debt);
        pool.borrowed_sol = pool.borrowed_sol.saturating_sub(position.principal);
        (repaid, quote.sol - repaid)
    } else {
        pool.borrowed_token = pool.borrowed_token.saturating_sub(position.principal);
        // A partial buy-back can never exceed the debt; the exact one equals it.
        (quote.token.min(debt), position.held - quote.sol)
    };
    accs.lend_pool.settle(position.debt_shares, repaid)?;
    let bonus = if liquidated {
        math::mul_div(quote.sol, LIQUIDATION_BONUS_BPS, BPS_DENOMINATOR)?.min(remaining)
    } else {
        0
    };
    let payout = remaining - bonus;
    require!(
        !by_owner || payout >= min_payout,
        MoonSwapError::SlippageExceeded
    );

    let (id, bump) = (position.id.to_le_bytes(), [position.bump]);
    let seeds: &[&[&[u8]]] = &[&[POSITION_SEED, owner.as_ref(), &id, &bump]];
    let signer = accs.position.to_account_info();
    // Includes stray deposits, which would otherwise keep the escrow from closing. They
    // stay in the pool vault and do not count as reserves.
    accs.market.receive_token(
        &accs.escrow_token,
        signer.clone(),
        accs.escrow_token.amount,
        seeds,
    )?;
    if accs.position.is_long {
        accs.market.pay_sol(&accs.vault, repaid)?;
        accs.market.pay_sol(&accs.escrow_sol, remaining)?;
    } else {
        accs.market
            .receive_sol(&accs.escrow_sol, signer.clone(), quote.sol, seeds)?;
        accs.market.pay_token(&accs.vault, repaid)?;
    }
    token::close(&accs.escrow_token, signer.clone(), signer.clone(), seeds)?;
    token::close(&accs.escrow_sol, signer.clone(), signer, seeds)?;
    if accs.market.pool.refunds_enabled {
        accs.refunds
            .refund(&mut accs.config, &owner, quote.fee, now)?;
    }
    emit!(PositionClosed {
        position: accs.position.key(),
        pool: pool_key,
        owner,
        is_long: accs.position.is_long,
        liquidated,
        collateral: accs.position.collateral,
        entry_sol: accs.position.entry_sol,
        entry_token: accs.position.entry_token,
        exit_sol: quote.sol,
        exit_token: quote.token,
        opened_at: accs.position.opened_at,
        closed_at: now,
        payout,
        bad_debt: debt - repaid,
    });

    // The position now holds payout, bonus, tip and rent as lamports. `close = owner`
    // sends whatever is left after this to the owner.
    if !by_owner {
        let earned = bonus + KEEPER_TIP_LAMPORTS;
        accs.position.sub_lamports(earned)?;
        accs.authority.add_lamports(earned)?;
    }
    Ok(())
}
