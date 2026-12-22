//! Trades with liquidity from outside MoonSwap, such as routes found by an aggregator.
//!
//! The program neither knows nor trusts the venue. `pay_fee` settles the trading fee of a
//! swap in the same transaction, `fill_order` lets anyone deliver what an order asks for
//! in exchange for its escrow, wherever the delivery comes from.

use crate::{
    constants::*,
    errors::MoonSwapError,
    events::{FeePaid, Trade, TradeKind},
    instructions::orders::release,
    market::*,
    math::{mul_div, mul_div_ceil},
    state::*,
    token,
};
use anchor_lang::{prelude::*, system_program};
use anchor_spl::{
    token::{sync_native, SyncNative, Token},
    token_2022::Token2022,
    token_interface::{Mint, TokenAccount},
};

/// Where fees go that no liquidity provider has a share in.
#[derive(Accounts)]
pub struct FeeAccounts<'info> {
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [STAKE_POOL_SEED], bump = stake_pool.bump)]
    pub stake_pool: Box<Account<'info, StakePool>>,
    #[account(mut, seeds = [STAKE_REWARDS_SEED], bump)]
    pub stake_rewards: Box<InterfaceAccount<'info, TokenAccount>>,
    /// CHECK: only receives lamports. Not wrapped SOL, because the treasury could close that
    /// account and thereby stop all trades.
    #[account(mut, address = config.params.treasury)]
    pub treasury: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

impl<'info> FeeAccounts<'info> {
    /// Splits `fee` lamports of the payer between stakers and treasury.
    fn collect(&mut self, payer: &Signer<'info>, fee: u64, now: i64) -> Result<()> {
        let share = self.config.params.staker_share_bps as u64;
        let mut for_stakers = mul_div(fee, share, BPS_DENOMINATOR)?;
        // An empty wallet cannot receive small amounts. That must not block trading either.
        let minimum = Rent::get()?.minimum_balance(0);
        if self.treasury.lamports() + (fee - for_stakers) < minimum {
            for_stakers = fee;
        }
        if fee > for_stakers {
            pay_lamports(payer, self.treasury.to_account_info(), fee - for_stakers)?;
        }
        if for_stakers > 0 {
            self.stake_pool.add_rewards(for_stakers, now)?;
            pay_lamports(payer, self.stake_rewards.to_account_info(), for_stakers)?;
            sync_native(CpiContext::new(
                self.token_program.key(),
                SyncNative {
                    account: self.stake_rewards.to_account_info(),
                },
            ))?;
        }
        Ok(())
    }
}

fn pay_lamports<'info>(from: &Signer<'info>, to: AccountInfo<'info>, lamports: u64) -> Result<()> {
    system_program::transfer(
        CpiContext::new(
            system_program::ID,
            system_program::Transfer {
                from: from.to_account_info(),
                to,
            },
        ),
        lamports,
    )
}

#[derive(Accounts)]
pub struct PayFee<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub fees: FeeAccounts<'info>,
    pub refunds: RefundAccounts<'info>,
    pub token_2022_program: Program<'info, Token2022>,
}

pub fn pay_fee(ctx: Context<PayFee>, lamports: u64) -> Result<()> {
    require!(lamports > 0, MoonSwapError::ZeroAmount);
    let accs = ctx.accounts;
    let now = Clock::get()?.unix_timestamp;
    let payer = accs.payer.key();
    accs.fees.collect(&accs.payer, lamports, now)?;
    emit!(FeePaid {
        payer,
        fee: lamports,
        fee_bps: accs.fees.config.params.total_fee_bps(),
        timestamp: now,
    });
    accs.refunds
        .refund(&mut accs.fees.config, &payer, lamports, now)
}

#[derive(Accounts)]
pub struct FillOrder<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,
    /// CHECK: only receives lamports; must be the order's owner.
    #[account(mut, address = order.owner)]
    pub owner: UncheckedAccount<'info>,
    #[account(mut, has_one = token_mint, close = owner)]
    pub order: Box<Account<'info, Order>>,
    pub token_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, seeds = [ESCROW_TOKEN_SEED, order.key().as_ref()], bump)]
    pub escrow_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, seeds = [ESCROW_SOL_SEED, order.key().as_ref()], bump)]
    pub escrow_sol: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, dup, token::mint = token_mint, token::authority = owner)]
    pub owner_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, dup, token::mint = token_mint, token::authority = keeper)]
    pub keeper_token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub fees: FeeAccounts<'info>,
    pub refunds: RefundAccounts<'info>,
    pub token_2022_program: Program<'info, Token2022>,
}

/// The keeper hands `amount_out` to the owner, pays the trading fee and receives the escrow.
/// Together with a swap in the same transaction it risks nothing. For sells `amount_out` is
/// what the owner receives after the fee.
pub fn fill_order(ctx: Context<FillOrder>, amount_out: u64) -> Result<()> {
    let accs = ctx.accounts;
    let now = Clock::get()?.unix_timestamp;
    let (owner, is_buy, amount_in) = (accs.order.owner, accs.order.is_buy, accs.order.amount_in);
    require!(accs.order.stop_price == 0, MoonSwapError::TriggerNotReached);
    require!(
        amount_out >= accs.order.min_amount_out,
        MoonSwapError::SlippageExceeded
    );

    let bps = accs.fees.config.params.total_fee_bps() as u64;
    let (sol_amount, token_amount) = if is_buy {
        (amount_in, amount_out)
    } else {
        (amount_out, amount_in)
    };
    let fee = if is_buy {
        mul_div_ceil(amount_in, bps, BPS_DENOMINATOR)?
    } else {
        mul_div_ceil(amount_out, bps, BPS_DENOMINATOR - bps)?
    };
    accs.fees.collect(&accs.keeper, fee, now)?;

    let token_receiver = if is_buy {
        token::transfer(
            &accs.keeper_token,
            &accs.owner_token,
            &accs.token_mint,
            accs.keeper.to_account_info(),
            amount_out,
            &[],
        )?;
        &accs.owner_token
    } else {
        pay_lamports(&accs.keeper, accs.owner.to_account_info(), amount_out)?;
        &accs.keeper_token
    };
    release(
        &accs.order,
        &accs.escrow_token,
        &accs.escrow_sol,
        &accs.token_mint,
        token_receiver,
    )?;
    emit!(Trade {
        pool: accs.token_mint.key(),
        trader: owner,
        kind: TradeKind::LimitOrder,
        is_buy,
        sol_amount,
        token_amount,
        fee,
        reserve_sol: 0,
        reserve_token: 0,
        timestamp: now,
    });
    accs.refunds
        .refund(&mut accs.fees.config, &owner, fee, now)?;

    // Whatever else the order account holds is rent and goes back to the owner.
    let reward = KEEPER_TIP_LAMPORTS + if is_buy { amount_in } else { 0 };
    accs.order.sub_lamports(reward)?;
    accs.keeper.add_lamports(reward)?;
    Ok(())
}
