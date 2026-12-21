use crate::{constants::*, errors::MoonSwapError, math::SwapAmounts, oracle::Oracle};
use anchor_lang::prelude::*;

#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, Debug, PartialEq, Eq)]
pub struct ConfigParams {
    /// Owner of the token accounts that receive protocol fees.
    pub treasury: Pubkey,
    /// Fee that stays in the pool for liquidity providers.
    pub lp_fee_bps: u16,
    /// Fee that goes to the treasury.
    pub protocol_fee_bps: u16,
    /// Share of the order volume paid back in MSW.
    pub reward_bps: u16,
    /// Most MSW (base units) all traders together can receive per UTC day.
    pub daily_reward_cap: u64,
    /// Most lamports of network fees refunded per transaction.
    pub max_tx_cost_lamports: u64,
    /// Averaging window of the price oracle.
    pub twap_window_secs: i64,
}

impl ConfigParams {
    pub fn validate(&self) -> Result<()> {
        require!(
            self.treasury != Pubkey::default()
                && self.lp_fee_bps as u32 + self.protocol_fee_bps as u32
                    <= MAX_TOTAL_FEE_BPS as u32
                && self.reward_bps <= MAX_REWARD_BPS
                && self.max_tx_cost_lamports <= MAX_TX_COST_LAMPORTS
                && (MIN_TWAP_WINDOW_SECS..=MAX_TWAP_WINDOW_SECS).contains(&self.twap_window_secs),
            MoonSwapError::InvalidConfig
        );
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub pending_admin: Option<Pubkey>,
    pub msw_mint: Pubkey,
    /// MSW/WSOL pool used to price rewards. No rewards are paid until it is set.
    pub reference_pool: Option<Pubkey>,
    pub params: ConfigParams,
    /// UTC day `rewards_today` refers to.
    pub reward_day: i64,
    pub rewards_today: u64,
    pub rewards_total: u64,
    pub bump: u8,
    pub reward_vault_bump: u8,
}

impl Config {
    /// MSW that may still be paid out today.
    pub fn remaining_today(&self, now: i64) -> u64 {
        let spent = if now.div_euclid(SECONDS_PER_DAY) == self.reward_day {
            self.rewards_today
        } else {
            0
        };
        self.params.daily_reward_cap.saturating_sub(spent)
    }

    pub fn record_reward(&mut self, amount: u64, now: i64) {
        let day = now.div_euclid(SECONDS_PER_DAY);
        if day != self.reward_day {
            self.reward_day = day;
            self.rewards_today = 0;
        }
        self.rewards_today = self.rewards_today.saturating_add(amount);
        self.rewards_total = self.rewards_total.saturating_add(amount);
    }
}

#[account]
#[derive(InitSpace)]
pub struct Pool {
    pub mint_a: Pubkey,
    pub mint_b: Pubkey,
    pub vault_a: Pubkey,
    pub vault_b: Pubkey,
    pub lp_mint: Pubkey,
    /// Tracked separately from vault balances, so donations cannot move the price.
    pub reserve_a: u64,
    pub reserve_b: u64,
    pub protocol_fees_a: u64,
    pub protocol_fees_b: u64,
    /// Set by the admin after vetting the pool; see README "Rewards".
    pub rewards_enabled: bool,
    pub oracle: Oracle,
    pub bump: u8,
}

impl Pool {
    pub fn contains(&self, mint: &Pubkey) -> bool {
        self.mint_a == *mint || self.mint_b == *mint
    }

    pub fn other_mint(&self, mint: &Pubkey) -> Result<Pubkey> {
        if self.mint_a == *mint {
            Ok(self.mint_b)
        } else if self.mint_b == *mint {
            Ok(self.mint_a)
        } else {
            err!(MoonSwapError::InvalidMint)
        }
    }

    pub fn vault_of(&self, mint: &Pubkey) -> Result<Pubkey> {
        if self.mint_a == *mint {
            Ok(self.vault_a)
        } else if self.mint_b == *mint {
            Ok(self.vault_b)
        } else {
            err!(MoonSwapError::InvalidMint)
        }
    }

    /// (reserve of `mint_in`, reserve of the other token)
    pub fn reserves_from(&self, mint_in: &Pubkey) -> Result<(u64, u64)> {
        if self.mint_a == *mint_in {
            Ok((self.reserve_a, self.reserve_b))
        } else if self.mint_b == *mint_in {
            Ok((self.reserve_b, self.reserve_a))
        } else {
            err!(MoonSwapError::InvalidMint)
        }
    }

    /// Must run before every reserve change, so the old price is what gets averaged.
    pub fn update_oracle(&mut self, now: i64, window: i64) {
        self.oracle
            .accrue(self.reserve_a, self.reserve_b, now, window);
    }

    pub fn apply_swap(&mut self, mint_in: &Pubkey, swap: &SwapAmounts) -> Result<()> {
        let to_reserve = swap.amount_in - swap.protocol_fee;
        let (reserve_in, reserve_out, fees) = if self.mint_a == *mint_in {
            (
                &mut self.reserve_a,
                &mut self.reserve_b,
                &mut self.protocol_fees_a,
            )
        } else {
            (
                &mut self.reserve_b,
                &mut self.reserve_a,
                &mut self.protocol_fees_b,
            )
        };
        let k_before = *reserve_in as u128 * *reserve_out as u128;
        *reserve_in = reserve_in
            .checked_add(to_reserve)
            .ok_or(MoonSwapError::MathOverflow)?;
        *reserve_out = reserve_out
            .checked_sub(swap.amount_out)
            .ok_or(MoonSwapError::InsufficientLiquidity)?;
        *fees = fees
            .checked_add(swap.protocol_fee)
            .ok_or(MoonSwapError::MathOverflow)?;
        require!(
            *reserve_in as u128 * *reserve_out as u128 >= k_before,
            MoonSwapError::MathOverflow
        );
        Ok(())
    }

    /// Value of `amount` of `mint_in` in the pool's other token, taking the lower of
    /// the time-weighted and the current price. `None` while the oracle warms up.
    pub fn conservative_quote(
        &self,
        mint_in: &Pubkey,
        amount: u64,
        now: i64,
        window: i64,
    ) -> Option<u64> {
        let (reserve_in, reserve_out) = self.reserves_from(mint_in).ok()?;
        if reserve_in == 0 || reserve_out == 0 {
            return None;
        }
        let mut oracle = self.oracle;
        oracle.accrue(self.reserve_a, self.reserve_b, now, window);
        let twap = if self.mint_a == *mint_in {
            oracle.twap_a
        } else {
            oracle.twap_b
        };
        if twap == 0 {
            return None;
        }
        let at_twap = Oracle::apply(twap, amount)?;
        let at_spot = amount as u128 * reserve_out as u128 / reserve_in as u128;
        u64::try_from(at_twap.min(at_spot)).ok()
    }
}
