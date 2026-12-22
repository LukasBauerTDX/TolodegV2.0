use crate::{
    constants::*,
    errors::MoonSwapError,
    events::{Trade, TradeKind},
    math::{self, mul_div, mul_div_ceil, Amount, Fees, Quote},
    price::{self, Average},
};
use anchor_lang::prelude::*;

#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, Debug, PartialEq, Eq)]
pub struct ConfigParams {
    /// Owner of the token account that receives protocol fees.
    pub treasury: Pubkey,
    /// Fee that stays in the pool for liquidity providers.
    pub lp_fee_bps: u16,
    /// Fee that goes to stakers and treasury.
    pub protocol_fee_bps: u16,
    /// Share of the protocol fee for MSW stakers; the treasury gets the rest.
    pub staker_share_bps: u16,
    /// Share of the trading fee paid back in MSW; 10 000 = all of it.
    pub refund_bps: u16,
    /// Most MSW (base units) all traders together can receive per UTC day.
    pub daily_refund_cap: u64,
    /// Averaging window of the MSW price used for refunds.
    pub price_window_secs: u32,
    /// Highest leverage for new positions.
    pub max_leverage: u8,
    /// Positions with less equity than this share of their value can be liquidated.
    pub maintenance_margin_bps: u16,
}

impl ConfigParams {
    pub fn validate(&self) -> Result<()> {
        require!(
            self.treasury != Pubkey::default()
                && self.lp_fee_bps as u32 + self.protocol_fee_bps as u32
                    <= MAX_TOTAL_FEE_BPS as u32
                && self.refund_bps as u64 <= BPS_DENOMINATOR
                && self.staker_share_bps as u64 <= BPS_DENOMINATOR
                && (MIN_PRICE_WINDOW_SECS..=MAX_PRICE_WINDOW_SECS)
                    .contains(&self.price_window_secs)
                && (1..=MAX_LEVERAGE).contains(&self.max_leverage)
                // Lenders need a cushion, and max leverage must be openable at all.
                && self.maintenance_margin_bps >= 300
                && self.maintenance_margin_bps + INITIAL_MARGIN_BUFFER_BPS
                    < 10_000 / self.max_leverage as u16,
            MoonSwapError::InvalidConfig
        );
        Ok(())
    }

    pub fn total_fee_bps(&self) -> u16 {
        self.lp_fee_bps + self.protocol_fee_bps
    }

    pub fn fees(&self) -> Fees {
        Fees {
            lp_bps: self.lp_fee_bps,
            protocol_bps: self.protocol_fee_bps,
        }
    }
}

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub pending_admin: Option<Pubkey>,
    pub msw_mint: Pubkey,
    /// MSW/SOL pool that prices the refunds. Nothing is refunded until it is set.
    pub reference_pool: Option<Pubkey>,
    pub params: ConfigParams,
    /// UTC day `refunded_today` refers to.
    pub refund_day: i64,
    pub refunded_today: u64,
    pub refunded_total: u64,
    pub bump: u8,
}

impl Config {
    /// MSW that may still be paid out today.
    pub fn remaining_today(&self, now: i64) -> u64 {
        let spent = if now.div_euclid(SECONDS_PER_DAY) == self.refund_day {
            self.refunded_today
        } else {
            0
        };
        self.params.daily_refund_cap.saturating_sub(spent)
    }

    pub fn record_refund(&mut self, amount: u64, now: i64) {
        let day = now.div_euclid(SECONDS_PER_DAY);
        if day != self.refund_day {
            self.refund_day = day;
            self.refunded_today = 0;
        }
        self.refunded_today = self.refunded_today.saturating_add(amount);
        self.refunded_total = self.refunded_total.saturating_add(amount);
    }
}

/// TOKEN/SOL pool.
#[account]
#[derive(InitSpace)]
pub struct Pool {
    pub token_mint: Pubkey,
    pub vault_token: Pubkey,
    pub vault_sol: Pubkey,
    pub lp_mint: Pubkey,
    /// Tracked separately from vault balances, so donations cannot move the price.
    pub reserve_token: u64,
    pub reserve_sol: u64,
    /// Lamports earned by the liquidity providers. Kept out of the price curve: as part of
    /// the reserves they would raise the token price, and a trader selling back what they
    /// just bought would recover part of a fee that is refunded already.
    pub lp_fees: u64,
    /// Lamports waiting for stakers and treasury.
    pub protocol_fees: u64,
    /// Averages of the price over `price_window_secs` and `MARGIN_WINDOW_SECS`.
    pub slow_price: Average,
    pub fast_price: Average,
    pub last_update: i64,
    /// Both are set by the admin after vetting the pool; see README.
    pub refunds_enabled: bool,
    pub margin_enabled: bool,
    /// Principal currently borrowed by long and short positions of this pool.
    pub borrowed_sol: u64,
    pub borrowed_token: u64,
    pub bump: u8,
}

impl Pool {
    pub fn spot_price(&self) -> u128 {
        price::spot(self.reserve_sol, self.reserve_token)
    }

    /// Must run before every reserve change, so the old price is what gets averaged.
    pub fn update_averages(&mut self, now: i64, slow_window: u32) {
        let spot = self.spot_price();
        if spot == 0 {
            return;
        }
        let elapsed = now.saturating_sub(self.last_update).max(0) as u64;
        self.slow_price.update(spot, elapsed, slow_window);
        self.fast_price.update(spot, elapsed, MARGIN_WINDOW_SECS);
        self.last_update = self.last_update.max(now);
    }

    /// SOL that belongs to the liquidity providers.
    pub fn lp_sol(&self) -> Result<u64> {
        self.reserve_sol
            .checked_add(self.lp_fees)
            .ok_or_else(|| error!(MoonSwapError::MathOverflow))
    }

    /// Quotes a trade, books it into the reserves and emits it.
    #[allow(clippy::too_many_arguments)]
    pub fn trade(
        &mut self,
        address: Pubkey,
        trader: Pubkey,
        kind: TradeKind,
        is_buy: bool,
        amount: Amount,
        params: &ConfigParams,
        now: i64,
    ) -> Result<Quote> {
        self.update_averages(now, params.price_window_secs);
        let quote = if is_buy {
            math::quote_buy
        } else {
            math::quote_sell
        }(amount, self.reserve_sol, self.reserve_token, params.fees())?;
        let k_before = self.reserve_sol as u128 * self.reserve_token as u128;
        let (sol, token) = if is_buy {
            (
                self.reserve_sol.checked_add(quote.sol - quote.fee),
                self.reserve_token.checked_sub(quote.token),
            )
        } else {
            (
                self.reserve_sol.checked_sub(quote.sol + quote.fee),
                self.reserve_token.checked_add(quote.token),
            )
        };
        self.reserve_sol = sol.ok_or(MoonSwapError::MathOverflow)?;
        self.reserve_token = token.ok_or(MoonSwapError::MathOverflow)?;
        self.lp_fees = self
            .lp_fees
            .checked_add(quote.fee - quote.protocol_fee)
            .ok_or(MoonSwapError::MathOverflow)?;
        self.protocol_fees = self
            .protocol_fees
            .checked_add(quote.protocol_fee)
            .ok_or(MoonSwapError::MathOverflow)?;
        require!(
            self.reserve_sol as u128 * self.reserve_token as u128 >= k_before,
            MoonSwapError::MathOverflow
        );
        emit!(Trade {
            pool: address,
            trader,
            kind,
            is_buy,
            sol_amount: quote.sol,
            token_amount: quote.token,
            fee: quote.fee,
            reserve_sol: self.reserve_sol,
            reserve_token: self.reserve_token,
            timestamp: now,
        });
        Ok(quote)
    }

    pub fn require_stable_price(&self) -> Result<()> {
        require!(
            price::is_close(self.spot_price(), self.fast_price.0),
            MoonSwapError::PriceDeviation
        );
        Ok(())
    }
}

/// Lenders deposit one asset, margin traders borrow it.
#[account]
#[derive(InitSpace)]
pub struct LendPool {
    pub mint: Pubkey,
    pub vault: Pubkey,
    pub share_mint: Pubkey,
    /// Lendable balance, tracked separately from the vault.
    pub cash: u64,
    /// Outstanding debt including accrued interest.
    pub debt: u64,
    pub debt_shares: u64,
    pub last_accrual: i64,
    pub bump: u8,
}

impl LendPool {
    pub fn accrue(&mut self, now: i64) -> Result<()> {
        let elapsed = now.saturating_sub(self.last_accrual).max(0) as u128;
        self.last_accrual = self.last_accrual.max(now);
        if self.debt == 0 || elapsed == 0 {
            return Ok(());
        }
        let assets = self.assets()? as u128;
        let debt = self.debt as u128;
        let rate_bps = BORROW_BASE_BPS as u128 + BORROW_SLOPE_BPS as u128 * debt / assets;
        // debt < 2^64, rate < 2^13, elapsed < 2^40: fits into u128.
        let interest =
            debt * rate_bps * elapsed / (BPS_DENOMINATOR as u128 * SECONDS_PER_YEAR as u128);
        self.debt = u64::try_from(debt + interest).map_err(|_| MoonSwapError::MathOverflow)?;
        Ok(())
    }

    /// Everything that belongs to the lenders.
    pub fn assets(&self) -> Result<u64> {
        self.cash
            .checked_add(self.debt)
            .ok_or_else(|| error!(MoonSwapError::MathOverflow))
    }

    pub fn shares_for_deposit(&self, amount: u64, supply: u64) -> Result<u64> {
        mul_div(amount, supply + MINIMUM_LIQUIDITY, self.assets()? + 1)
    }

    pub fn amount_for_shares(&self, shares: u64, supply: u64) -> Result<u64> {
        mul_div(shares, self.assets()? + 1, supply + MINIMUM_LIQUIDITY)
    }

    /// Books a loan and returns the debt shares.
    pub fn borrow(&mut self, amount: u64) -> Result<u64> {
        self.cash = self
            .cash
            .checked_sub(amount)
            .ok_or(MoonSwapError::InsufficientLiquidity)?;
        let shares = if self.debt_shares == 0 || self.debt == 0 {
            amount
        } else {
            mul_div_ceil(amount, self.debt_shares, self.debt)?
        };
        self.debt += amount;
        self.debt_shares = self
            .debt_shares
            .checked_add(shares)
            .ok_or(MoonSwapError::MathOverflow)?;
        Ok(shares)
    }

    pub fn debt_of(&self, shares: u64) -> Result<u64> {
        if self.debt_shares == 0 {
            return Ok(0);
        }
        Ok(mul_div_ceil(shares, self.debt, self.debt_shares)?.min(self.debt))
    }

    /// Settles all of `shares` with `paid`; a shortfall is borne by the lenders.
    pub fn settle(&mut self, shares: u64, paid: u64) -> Result<()> {
        let owed = self.debt_of(shares)?;
        self.debt -= owed;
        self.debt_shares -= shares;
        self.cash = self
            .cash
            .checked_add(paid)
            .ok_or(MoonSwapError::MathOverflow)?;
        Ok(())
    }
}

/// Resting order. The input sits in an escrow only this program can move.
#[account]
#[derive(InitSpace)]
pub struct Order {
    pub owner: Pubkey,
    pub token_mint: Pubkey,
    /// None if the token has no pool here; then only `fill_order` can complete the order.
    pub pool: Option<Pubkey>,
    pub id: u64,
    pub is_buy: bool,
    /// SOL for buys, tokens for sells.
    pub amount_in: u64,
    /// The limit: executing for less is impossible.
    pub min_amount_out: u64,
    /// Zero for limit orders. Otherwise the order wakes up once the averaged price has
    /// fallen to (sell) or risen to (buy) this value.
    pub stop_price: u128,
    pub created_at: i64,
    pub bump: u8,
}

impl Order {
    pub fn is_triggered(&self, price: u128) -> bool {
        self.stop_price == 0
            || if self.is_buy {
                price >= self.stop_price
            } else {
                price <= self.stop_price
            }
    }
}

/// Isolated margin position. Longs borrow SOL and hold tokens, shorts borrow tokens and
/// hold SOL (collateral and sale proceeds). Holdings never leave the program.
#[account]
#[derive(InitSpace)]
pub struct Position {
    pub owner: Pubkey,
    pub pool: Pubkey,
    pub id: u64,
    pub is_long: bool,
    /// Lamports put in by the owner.
    pub collateral: u64,
    /// Tokens (long) or lamports (short).
    pub held: u64,
    pub debt_shares: u64,
    /// Originally borrowed amount: lamports (long) or tokens (short).
    pub principal: u64,
    /// SOL and tokens of the opening trade; their ratio is the entry price.
    pub entry_sol: u64,
    pub entry_token: u64,
    /// Zero = not set.
    pub take_profit: u128,
    pub stop_loss: u128,
    pub opened_at: i64,
    pub bump: u8,
}

impl Position {
    /// Whether equity at `price` is below `margin_bps` of the position's value.
    pub fn is_below_margin(&self, debt: u64, price: u128, margin_bps: u16) -> bool {
        let (assets, liabilities, notional) = if self.is_long {
            let value = price::to_lamports(self.held, price);
            (value, debt, value)
        } else {
            let value = price::to_lamports(debt, price);
            (self.held, value, value)
        };
        let equity = assets.saturating_sub(liabilities) as u128;
        equity * (BPS_DENOMINATOR as u128) < notional as u128 * margin_bps as u128
            || assets <= liabilities
    }

    pub fn is_triggered(&self, price: u128) -> bool {
        let (up, down) = if self.is_long {
            (self.take_profit, self.stop_loss)
        } else {
            (self.stop_loss, self.take_profit)
        };
        (up != 0 && price >= up) || (down != 0 && price <= down)
    }
}

/// All staked MSW and the SOL that is being paid out to stakers.
#[account]
#[derive(InitSpace)]
pub struct StakePool {
    pub total_staked: u64,
    /// Lamports earned so far by one base unit of MSW that was staked all along, Q64.64.
    pub reward_per_token: u128,
    /// Lamports that are released evenly until `period_end`.
    pub undistributed: u64,
    pub period_end: i64,
    pub last_update: i64,
    pub bump: u8,
}

impl StakePool {
    /// Releases what has become due. Must run before every change of the stakes.
    pub fn update(&mut self, now: i64) -> Result<()> {
        let elapsed = now.saturating_sub(self.last_update).max(0);
        self.last_update += elapsed;
        if self.undistributed == 0 || elapsed == 0 {
            return Ok(());
        }
        if self.total_staked == 0 {
            // Nobody to pay: wait instead of wasting the rewards.
            self.period_end += elapsed;
            return Ok(());
        }
        let left = self.period_end - (self.last_update - elapsed);
        let released = if elapsed >= left {
            self.undistributed
        } else {
            mul_div(self.undistributed, elapsed as u64, left as u64)?
        };
        self.undistributed -= released;
        self.reward_per_token += ((released as u128) << 64) / self.total_staked as u128;
        Ok(())
    }

    /// Adds rewards. The remaining time becomes the average of old and new rewards weighted
    /// by amount, so tiny payments cannot be used to delay the rest.
    pub fn add_rewards(&mut self, amount: u64, now: i64) -> Result<()> {
        self.update(now)?;
        let total = self
            .undistributed
            .checked_add(amount)
            .ok_or(MoonSwapError::MathOverflow)?;
        if total > 0 {
            let old = self.undistributed as u128 * (self.period_end - now).max(0) as u128;
            let new = amount as u128 * STAKE_PERIOD_SECS as u128;
            self.period_end = now + (old + new).div_ceil(total as u128) as i64;
        }
        self.undistributed = total;
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct StakeAccount {
    pub owner: Pubkey,
    pub amount: u64,
    /// `StakePool::reward_per_token` up to which `pending` is settled.
    pub reward_per_token: u128,
    /// Lamports ready to be claimed.
    pub pending: u64,
    pub bump: u8,
}

impl StakeAccount {
    pub fn settle(&mut self, reward_per_token: u128) -> Result<()> {
        let earned = (reward_per_token - self.reward_per_token)
            .checked_mul(self.amount as u128)
            .ok_or(MoonSwapError::MathOverflow)?
            >> 64;
        self.pending += earned as u64;
        self.reward_per_token = reward_per_token;
        Ok(())
    }
}
