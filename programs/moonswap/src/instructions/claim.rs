//! Refunds for swaps made with Jupiter's widget. Jupiter builds those transactions, so this
//! program cannot take part in them. Instead the operator adds up the fees found on chain and
//! signs the total, and the trader collects whatever part of it is still open.

use crate::{constants::*, errors::MoonSwapError, market::*, state::*};
use anchor_lang::prelude::*;
use anchor_spl::token_2022::Token2022;

#[derive(Accounts)]
pub struct ClaimRefund<'info> {
    /// Pays for the transaction, so claims cost the operator nothing.
    #[account(mut)]
    pub trader: Signer<'info>,
    #[account(address = config.params.refund_operator @ MoonSwapError::Unauthorized)]
    pub operator: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        init_if_needed, payer = trader, space = 8 + RefundAccount::INIT_SPACE,
        seeds = [REFUND_SEED, trader.key().as_ref()], bump,
    )]
    pub refund_account: Box<Account<'info, RefundAccount>>,
    pub refunds: RefundAccounts<'info>,
    pub token_2022_program: Program<'info, Token2022>,
    pub system_program: Program<'info, System>,
}

/// `total_fee` counts every lamport of fees the trader ever paid through the widget. Because
/// it is a total, the same signature used twice pays only once.
pub fn claim_refund(ctx: Context<ClaimRefund>, total_fee: u64) -> Result<()> {
    let accs = ctx.accounts;
    let open = total_fee.saturating_sub(accs.refund_account.refunded_fee);
    let refunded = accs.refunds.refund(
        &mut accs.config,
        &accs.trader.key(),
        open,
        Clock::get()?.unix_timestamp,
    )?;
    require!(refunded > 0, MoonSwapError::NothingToRefund);
    accs.refund_account.refunded_fee += refunded;
    accs.refund_account.bump = ctx.bumps.refund_account;
    Ok(())
}
