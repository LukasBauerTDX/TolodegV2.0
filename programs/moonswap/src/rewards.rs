//! MSW trading rewards: network fee + `reward_bps` of the order volume.
//!
//! Rewards are best effort by design: whatever goes wrong here (no price yet, daily
//! cap reached, vault empty) reduces the reward to what is available and never
//! blocks the swap itself.

use crate::{constants::*, errors::MoonSwapError, math::mul_div, state::*, token};
use anchor_lang::prelude::*;
use anchor_lang::Discriminator;
use anchor_spl::token_interface::{Mint, TokenAccount};
use solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};

#[derive(Accounts)]
pub struct RewardAccounts<'info> {
    /// Read-only on purpose: it may be the very pool that is being traded.
    pub reference_pool: Option<Box<Account<'info, Pool>>>,
    /// Vetted X/WSOL pool that values orders containing neither WSOL nor MSW.
    pub volume_pool: Option<Box<Account<'info, Pool>>>,
    pub msw_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, seeds = [REWARD_VAULT_SEED], bump)]
    pub reward_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    /// Where the trader receives MSW. Omit it to trade without rewards.
    #[account(mut, dup, token::mint = msw_mint)]
    pub user_msw: Option<Box<InterfaceAccount<'info, TokenAccount>>>,
    /// CHECK: address is verified, read through the sysvar API only.
    #[account(address = solana_sdk_ids::sysvar::instructions::ID)]
    pub instructions: UncheckedAccount<'info>,
}

/// Amount of one token that moved in the order.
pub struct Leg {
    pub mint: Pubkey,
    pub amount: u64,
}

#[derive(Default)]
pub struct Reward {
    pub amount: u64,
    pub tx_cost_lamports: u64,
}

impl<'info> RewardAccounts<'info> {
    /// `pools_eligible`: every pool the order touched has been vetted for rewards.
    pub fn pay(
        &self,
        config: &mut Account<'info, Config>,
        user: &Pubkey,
        pools_eligible: bool,
        legs: &[Leg],
        now: i64,
    ) -> Result<Reward> {
        require_keys_eq!(
            self.msw_mint.key(),
            config.msw_mint,
            MoonSwapError::InvalidMint
        );
        let (Some(user_msw), true) = (&self.user_msw, pools_eligible) else {
            return Ok(Reward::default());
        };
        require_keys_eq!(user_msw.owner, *user, MoonSwapError::Unauthorized);

        let tx_cost = refundable_tx_cost(
            &self.instructions.to_account_info(),
            config.params.max_tx_cost_lamports,
        )?;
        let Some(owed) = self.reward_owed(config, legs, tx_cost, now) else {
            return Ok(Reward::default());
        };
        let amount = owed
            .min(config.remaining_today(now))
            .min(self.reward_vault.amount);
        if amount == 0 {
            return Ok(Reward::default());
        }

        config.record_reward(amount, now);
        token::transfer(
            &self.reward_vault,
            user_msw,
            &self.msw_mint,
            config.to_account_info(),
            amount,
            &[&[CONFIG_SEED, &[config.bump]]],
        )?;
        Ok(Reward {
            amount,
            tx_cost_lamports: tx_cost,
        })
    }

    /// Reward in MSW before caps, or `None` if it cannot be priced.
    fn reward_owed(&self, config: &Config, legs: &[Leg], tx_cost: u64, now: i64) -> Option<u64> {
        let reference = self
            .reference_pool
            .as_ref()
            .filter(|p| Some(p.key()) == config.reference_pool)?;
        let window = config.params.twap_window_secs;
        let bps = config.params.reward_bps as u64;
        let share = |amount: u64| mul_div(amount, bps, BPS_DENOMINATOR).ok();
        let lamports_to_msw =
            |lamports: u64| reference.conservative_quote(&WSOL_MINT, lamports, now, window);
        let leg = |mint: &Pubkey| legs.iter().find(|l| l.mint == *mint).map(|l| l.amount);

        if let Some(lamports) = leg(&WSOL_MINT) {
            return lamports_to_msw(share(lamports)?.checked_add(tx_cost)?);
        }
        if let Some(msw) = leg(&config.msw_mint) {
            return share(msw)?.checked_add(lamports_to_msw(tx_cost)?);
        }
        let volume_pool = self
            .volume_pool
            .as_ref()
            .filter(|p| p.rewards_enabled && p.contains(&WSOL_MINT))?;
        let priced = legs.iter().find(|l| volume_pool.contains(&l.mint))?;
        let lamports = volume_pool.conservative_quote(&priced.mint, priced.amount, now, window)?;
        lamports_to_msw(share(lamports)?.checked_add(tx_cost)?)
    }
}

/// Network fee of the running transaction: base fee for one signature plus the
/// priority fee requested through the ComputeBudget program.
///
/// Refunded once per transaction and only when MoonSwap is called directly;
/// otherwise a transaction could stack swaps and collect the same fee many times.
/// The cap matters because a validator gets priority fees back and could otherwise
/// farm arbitrarily large refunds.
fn refundable_tx_cost(instructions: &AccountInfo, cap: u64) -> Result<u64> {
    let current = load_current_index_checked(instructions)? as usize;
    let mut unit_limit = DEFAULT_COMPUTE_UNIT_LIMIT;
    let mut unit_price: u64 = 0;

    let mut index = 0;
    while let Ok(ix) = load_instruction_at_checked(index, instructions) {
        if ix.program_id == solana_sdk_ids::compute_budget::ID {
            match (ix.data.first(), ix.data.len()) {
                (Some(2), 5) => unit_limit = u32::from_le_bytes(ix.data[1..5].try_into().unwrap()),
                (Some(3), 9) => unit_price = u64::from_le_bytes(ix.data[1..9].try_into().unwrap()),
                _ => {}
            }
        }
        if index < current && ix.program_id == crate::ID && is_swap(&ix.data) {
            return Ok(0);
        }
        if index == current && ix.program_id != crate::ID {
            return Ok(0);
        }
        index += 1;
    }

    let priority = (unit_limit as u128 * unit_price as u128).div_ceil(1_000_000);
    let total = priority + BASE_FEE_LAMPORTS as u128;
    Ok(total.min(cap as u128) as u64)
}

fn is_swap(data: &[u8]) -> bool {
    [
        crate::instruction::SwapExactIn::DISCRIMINATOR,
        crate::instruction::SwapExactOut::DISCRIMINATOR,
        crate::instruction::SwapTwoHop::DISCRIMINATOR,
    ]
    .iter()
    .any(|d| data.starts_with(d))
}
