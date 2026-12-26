//! Account groups shared by everything that trades against a pool.

use crate::{
    constants::*,
    errors::MoonSwapError,
    events::FeeRefunded,
    math::{mul_div, mul_div_ceil},
    price,
    state::*,
    token,
};
use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount};

#[derive(Accounts)]
pub struct MarketAccounts<'info> {
    #[account(mut, has_one = token_mint, has_one = vault_token, has_one = vault_sol)]
    pub pool: Box<Account<'info, Pool>>,
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(address = WSOL_MINT)]
    pub wsol_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut)]
    pub vault_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut)]
    pub vault_sol: Box<InterfaceAccount<'info, TokenAccount>>,
}

impl<'info> MarketAccounts<'info> {
    fn pay(
        &self,
        is_sol: bool,
        to: &InterfaceAccount<'info, TokenAccount>,
        amount: u64,
    ) -> Result<()> {
        let (vault, mint) = if is_sol {
            (&self.vault_sol, &self.wsol_mint)
        } else {
            (&self.vault_token, &self.token_mint)
        };
        let key = self.pool.token_mint;
        let bump = [self.pool.bump];
        token::transfer(
            vault,
            to,
            mint,
            self.pool.to_account_info(),
            amount,
            &[&[POOL_SEED, key.as_ref(), &bump]],
        )
    }

    pub fn pay_sol(&self, to: &InterfaceAccount<'info, TokenAccount>, amount: u64) -> Result<()> {
        self.pay(true, to, amount)
    }

    pub fn pay_token(&self, to: &InterfaceAccount<'info, TokenAccount>, amount: u64) -> Result<()> {
        self.pay(false, to, amount)
    }

    pub fn receive_sol(
        &self,
        from: &InterfaceAccount<'info, TokenAccount>,
        authority: AccountInfo<'info>,
        amount: u64,
        seeds: &[&[&[u8]]],
    ) -> Result<()> {
        token::transfer(
            from,
            &self.vault_sol,
            &self.wsol_mint,
            authority,
            amount,
            seeds,
        )
    }

    pub fn receive_token(
        &self,
        from: &InterfaceAccount<'info, TokenAccount>,
        authority: AccountInfo<'info>,
        amount: u64,
        seeds: &[&[&[u8]]],
    ) -> Result<()> {
        token::transfer(
            from,
            &self.vault_token,
            &self.token_mint,
            authority,
            amount,
            seeds,
        )
    }
}

/// Pays the trading fee back in MSW.
///
/// Best effort by design: a missing account, the daily cap or an empty vault reduce the
/// refund but never block the trade itself.
#[derive(Accounts)]
pub struct RefundAccounts<'info> {
    /// Read-only on purpose: it may be the very pool that is being traded.
    pub reference_pool: Option<Box<Account<'info, Pool>>>,
    pub msw_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, seeds = [REWARD_VAULT_SEED], bump)]
    pub reward_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    /// Where the trader receives MSW. Omit it to trade without refund.
    #[account(mut, dup, token::mint = msw_mint)]
    pub trader_msw: Option<Box<InterfaceAccount<'info, TokenAccount>>>,
}

impl<'info> RefundAccounts<'info> {
    /// `fee` in lamports, counting only fees paid in pools with refunds enabled. Returns how
    /// much of it was refunded.
    pub fn refund(
        &self,
        config: &mut Account<'info, Config>,
        trader: &Pubkey,
        fee: u64,
        now: i64,
    ) -> Result<u64> {
        require_keys_eq!(
            self.msw_mint.key(),
            config.msw_mint,
            MoonSwapError::InvalidMint
        );
        let Some(trader_msw) = &self.trader_msw else {
            return Ok(0);
        };
        require_keys_eq!(trader_msw.owner, *trader, MoonSwapError::Unauthorized);
        let full = self.value_in_msw(config, fee, now)?;
        let amount = full
            .min(config.remaining_today(now))
            .min(self.reward_vault.amount);
        if amount == 0 {
            return Ok(0);
        }
        let refunded = mul_div_ceil(fee, amount, full)?;
        config.record_refund(amount, now);
        token::transfer(
            &self.reward_vault,
            trader_msw,
            &self.msw_mint,
            config.to_account_info(),
            amount,
            &[&[CONFIG_SEED, &[config.bump]]],
        )?;
        emit!(FeeRefunded {
            trader: *trader,
            fee: refunded,
            msw_amount: amount,
        });
        Ok(refunded)
    }

    /// Uses the higher of current and averaged MSW price, so that crashing the price for
    /// a moment never increases the payout.
    fn value_in_msw(&self, config: &Config, fee: u64, now: i64) -> Result<u64> {
        let Some(pool) = &self.reference_pool else {
            return Ok(0);
        };
        if config.reference_pool != Some(pool.key()) {
            return Ok(0);
        }
        let lamports = mul_div(fee, config.params.refund_bps as u64, BPS_DENOMINATOR)?;
        let spot = pool.spot_price();
        let mut average = pool.slow_price;
        let elapsed = now.saturating_sub(pool.last_update).max(0) as u64;
        average.update(spot, elapsed, config.params.price_window_secs);
        Ok(price::to_tokens(lamports, spot.max(average.0)).unwrap_or(0))
    }
}
