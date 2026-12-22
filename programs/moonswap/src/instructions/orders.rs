//! Limit and stop orders. The input rests in an escrow; anyone may execute the order once
//! the pool offers the limit price and earns the prepaid tip for it. Orders are filled
//! completely or not at all.
//!
//! Tokens without a pool can be ordered too; see `external` for how those are filled.

use crate::{
    constants::*, errors::MoonSwapError, events::TradeKind, market::*, math::Amount, state::*,
    token,
};
use anchor_lang::{prelude::*, system_program};
use anchor_spl::{
    token::Token,
    token_2022::Token2022,
    token_interface::{Mint, TokenAccount, TokenInterface},
};

#[derive(Accounts)]
#[instruction(id: u64)]
pub struct PlaceOrder<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    /// Omitted for tokens that are not traded here.
    #[account(has_one = token_mint)]
    pub pool: Option<Box<Account<'info, Pool>>>,
    #[account(
        init, payer = owner, space = 8 + Order::INIT_SPACE,
        seeds = [ORDER_SEED, owner.key().as_ref(), &id.to_le_bytes()], bump,
    )]
    pub order: Box<Account<'info, Order>>,
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(address = WSOL_MINT)]
    pub wsol_mint: Box<InterfaceAccount<'info, Mint>>,
    /// The owner's wrapped SOL (buy) or tokens (sell).
    #[account(mut, token::authority = owner)]
    pub owner_input: Box<InterfaceAccount<'info, TokenAccount>>,
    // Both escrows are needed: one holds the input, the other receives the output.
    #[account(
        init, payer = owner, seeds = [ESCROW_TOKEN_SEED, order.key().as_ref()], bump,
        token::mint = token_mint, token::authority = order,
        token::token_program = mint_token_program,
    )]
    pub escrow_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init, payer = owner, seeds = [ESCROW_SOL_SEED, order.key().as_ref()], bump,
        token::mint = wsol_mint, token::authority = order, token::token_program = token_program,
    )]
    pub escrow_sol: Box<InterfaceAccount<'info, TokenAccount>>,
    pub mint_token_program: Interface<'info, TokenInterface>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn place_order(
    ctx: Context<PlaceOrder>,
    id: u64,
    is_buy: bool,
    amount_in: u64,
    min_amount_out: u64,
    stop_price: u128,
) -> Result<()> {
    require!(
        amount_in > 0 && min_amount_out > 0,
        MoonSwapError::ZeroAmount
    );
    let accs = ctx.accounts;
    if accs.pool.is_none() {
        require!(stop_price == 0, MoonSwapError::StopNeedsPool);
        require_keys_neq!(accs.token_mint.key(), WSOL_MINT, MoonSwapError::InvalidMint);
        token::assert_supported_mint(&accs.token_mint.to_account_info())?;
    }
    accs.order.set_inner(Order {
        owner: accs.owner.key(),
        token_mint: accs.token_mint.key(),
        pool: accs.pool.as_ref().map(|pool| pool.key()),
        id,
        is_buy,
        amount_in,
        min_amount_out,
        stop_price,
        created_at: Clock::get()?.unix_timestamp,
        bump: ctx.bumps.order,
    });
    prepay_tip(&accs.owner, accs.order.to_account_info())?;
    let (escrow, mint) = if is_buy {
        (&accs.escrow_sol, &accs.wsol_mint)
    } else {
        (&accs.escrow_token, &accs.token_mint)
    };
    token::transfer(
        &accs.owner_input,
        escrow,
        mint,
        accs.owner.to_account_info(),
        amount_in,
        &[],
    )
}

pub fn prepay_tip<'info>(owner: &Signer<'info>, to: AccountInfo<'info>) -> Result<()> {
    system_program::transfer(
        CpiContext::new(
            system_program::ID,
            system_program::Transfer {
                from: owner.to_account_info(),
                to,
            },
        ),
        KEEPER_TIP_LAMPORTS,
    )
}

#[derive(Accounts)]
pub struct CancelOrder<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, has_one = owner, close = owner)]
    pub order: Box<Account<'info, Order>>,
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, seeds = [ESCROW_TOKEN_SEED, order.key().as_ref()], bump)]
    pub escrow_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, seeds = [ESCROW_SOL_SEED, order.key().as_ref()], bump)]
    pub escrow_sol: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = token_mint, token::authority = owner)]
    pub owner_token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub token_2022_program: Program<'info, Token2022>,
}

pub fn cancel_order(ctx: Context<CancelOrder>) -> Result<()> {
    let accs = ctx.accounts;
    release(
        &accs.order,
        &accs.escrow_token,
        &accs.escrow_sol,
        &accs.token_mint,
        &accs.owner_token,
    )
}

/// Tokens go to `token_receiver`, wrapped SOL and rent to the order account as lamports.
pub fn release<'info>(
    order: &Account<'info, Order>,
    escrow_token: &InterfaceAccount<'info, TokenAccount>,
    escrow_sol: &InterfaceAccount<'info, TokenAccount>,
    token_mint: &InterfaceAccount<'info, Mint>,
    token_receiver: &InterfaceAccount<'info, TokenAccount>,
) -> Result<()> {
    let (id, bump) = (order.id.to_le_bytes(), [order.bump]);
    let seeds: &[&[&[u8]]] = &[&[ORDER_SEED, order.owner.as_ref(), &id, &bump]];
    let authority = order.to_account_info();
    token::transfer(
        escrow_token,
        token_receiver,
        token_mint,
        authority.clone(),
        // Everything, or a stray deposit could keep the escrow from closing.
        escrow_token.amount,
        seeds,
    )?;
    token::close(escrow_token, authority.clone(), authority.clone(), seeds)?;
    token::close(escrow_sol, authority.clone(), authority, seeds)
}

#[derive(Accounts)]
pub struct ExecuteOrder<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,
    /// CHECK: only receives lamports; must be the order's owner.
    #[account(mut, address = order.owner)]
    pub owner: UncheckedAccount<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    pub market: MarketAccounts<'info>,
    #[account(mut, constraint = order.pool == Some(market.pool.key()) @ MoonSwapError::InvalidMint,
        close = owner)]
    pub order: Box<Account<'info, Order>>,
    #[account(mut, seeds = [ESCROW_TOKEN_SEED, order.key().as_ref()], bump)]
    pub escrow_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, seeds = [ESCROW_SOL_SEED, order.key().as_ref()], bump)]
    pub escrow_sol: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, dup, token::mint = market.token_mint, token::authority = owner)]
    pub owner_token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub refunds: RefundAccounts<'info>,
    pub token_program: Program<'info, Token>,
    pub token_2022_program: Program<'info, Token2022>,
}

pub fn execute_order(ctx: Context<ExecuteOrder>) -> Result<()> {
    let accs = ctx.accounts;
    let now = Clock::get()?.unix_timestamp;
    let (owner, pool_key) = (accs.order.owner, accs.market.pool.key());
    let params = accs.config.params;
    accs.market
        .pool
        .update_averages(now, params.price_window_secs);
    require!(
        accs.order.is_triggered(accs.market.pool.fast_price.0),
        MoonSwapError::TriggerNotReached
    );
    if accs.order.stop_price != 0 {
        accs.market.pool.require_stable_price()?;
    }

    let is_buy = accs.order.is_buy;
    let quote = accs.market.pool.trade(
        pool_key,
        owner,
        TradeKind::LimitOrder,
        is_buy,
        Amount::ExactIn(accs.order.amount_in),
        &params,
        now,
    )?;
    let output = if is_buy { quote.token } else { quote.sol };
    require!(
        output >= accs.order.min_amount_out,
        MoonSwapError::SlippageExceeded
    );

    let (id, bump) = (accs.order.id.to_le_bytes(), [accs.order.bump]);
    let seeds: &[&[&[u8]]] = &[&[ORDER_SEED, owner.as_ref(), &id, &bump]];
    let authority = accs.order.to_account_info();
    if is_buy {
        accs.market
            .receive_sol(&accs.escrow_sol, authority, quote.sol, seeds)?;
        accs.market.pay_token(&accs.escrow_token, quote.token)?;
    } else {
        accs.market
            .receive_token(&accs.escrow_token, authority, quote.token, seeds)?;
        accs.market.pay_sol(&accs.escrow_sol, quote.sol)?;
    }
    accs.escrow_token.reload()?;
    release(
        &accs.order,
        &accs.escrow_token,
        &accs.escrow_sol,
        &accs.market.token_mint,
        &accs.owner_token,
    )?;
    if accs.market.pool.refunds_enabled {
        accs.refunds
            .refund(&mut accs.config, &owner, quote.fee, now)?;
    }
    accs.order.sub_lamports(KEEPER_TIP_LAMPORTS)?;
    accs.keeper.add_lamports(KEEPER_TIP_LAMPORTS)?;
    Ok(())
}
