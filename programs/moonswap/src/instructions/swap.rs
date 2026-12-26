use crate::{
    constants::*, errors::MoonSwapError, events::TradeKind, market::*, math::Amount, state::*,
};
use anchor_lang::prelude::*;
use anchor_spl::{token::Token, token_2022::Token2022, token_interface::TokenAccount};

#[derive(Accounts)]
pub struct Swap<'info> {
    pub user: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    pub market: MarketAccounts<'info>,
    #[account(mut, dup, token::mint = market.token_mint)]
    pub user_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = market.wsol_mint)]
    pub user_sol: Box<InterfaceAccount<'info, TokenAccount>>,
    pub refunds: RefundAccounts<'info>,
    pub token_program: Program<'info, Token>,
    pub token_2022_program: Program<'info, Token2022>,
}

/// `limit` is the least output for an exact input and the most input for an exact output.
fn swap(ctx: Context<Swap>, is_buy: bool, amount: Amount, limit: u64) -> Result<()> {
    let accs = ctx.accounts;
    let now = Clock::get()?.unix_timestamp;
    let pool_key = accs.market.pool.key();
    let user_key = accs.user.key();
    let quote = accs.market.pool.trade(
        pool_key,
        user_key,
        TradeKind::Swap,
        is_buy,
        amount,
        &accs.config.params,
        now,
    )?;
    let (input, output) = if is_buy {
        (quote.sol, quote.token)
    } else {
        (quote.token, quote.sol)
    };
    let within_limit = match amount {
        Amount::ExactIn(_) => output >= limit,
        Amount::ExactOut(_) => input <= limit,
    };
    require!(within_limit, MoonSwapError::SlippageExceeded);

    let user = accs.user.to_account_info();
    if is_buy {
        accs.market
            .receive_sol(&accs.user_sol, user, quote.sol, &[])?;
        accs.market.pay_token(&accs.user_token, quote.token)?;
    } else {
        accs.market
            .receive_token(&accs.user_token, user, quote.token, &[])?;
        accs.market.pay_sol(&accs.user_sol, quote.sol)?;
    }
    if accs.market.pool.refunds_enabled {
        accs.refunds
            .refund(&mut accs.config, &user_key, quote.fee, now)?;
    }
    Ok(())
}

pub fn swap_exact_in(
    ctx: Context<Swap>,
    is_buy: bool,
    amount_in: u64,
    min_amount_out: u64,
) -> Result<()> {
    swap(ctx, is_buy, Amount::ExactIn(amount_in), min_amount_out)
}

pub fn swap_exact_out(
    ctx: Context<Swap>,
    is_buy: bool,
    amount_out: u64,
    max_amount_in: u64,
) -> Result<()> {
    swap(ctx, is_buy, Amount::ExactOut(amount_out), max_amount_in)
}
