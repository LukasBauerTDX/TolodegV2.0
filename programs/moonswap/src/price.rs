//! Prices are lamports per token base unit in Q64.64.

use crate::constants::MAX_PRICE_DEVIATION_BPS;
use anchor_lang::prelude::*;

pub fn spot(reserve_sol: u64, reserve_token: u64) -> u128 {
    if reserve_token == 0 {
        return 0;
    }
    ((reserve_sol as u128) << 64) / reserve_token as u128
}

/// Lamports `tokens` are worth, rounded down and saturating.
pub fn to_lamports(tokens: u64, price: u128) -> u64 {
    let tokens = tokens as u128;
    let whole = (price >> 64).saturating_mul(tokens);
    let fraction = ((price & u64::MAX as u128) * tokens) >> 64;
    u64::try_from(whole.saturating_add(fraction)).unwrap_or(u64::MAX)
}

/// Tokens `lamports` buy, rounded down; `None` without a price.
pub fn to_tokens(lamports: u64, price: u128) -> Option<u64> {
    u64::try_from(((lamports as u128) << 64).checked_div(price)?).ok()
}

pub fn is_close(price: u128, average: u128) -> bool {
    average > 0 && price.abs_diff(average) <= average / 10_000 * MAX_PRICE_DEVIATION_BPS as u128
}

/// Time-weighted moving average. A price only gains weight by standing for a while, so
/// moving it within one transaction (or one second) has no effect.
#[derive(
    AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, Debug, Default, PartialEq, Eq,
)]
pub struct Average(pub u128);

impl Average {
    /// `price` was valid for the last `elapsed` seconds.
    pub fn update(&mut self, price: u128, elapsed: u64, window: u32) {
        let window = window as u128;
        let weight = (elapsed as u128).min(window);
        if self.0 == 0 || weight == window {
            self.0 = price;
        } else if price >= self.0 {
            self.0 += (price - self.0) / window * weight;
        } else {
            self.0 -= (self.0 - price) / window * weight;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ONE: u128 = 1 << 64;

    #[test]
    fn average_follows_time_not_updates() {
        let mut avg = Average::default();
        avg.update(ONE, 0, 60);
        assert_eq!(avg.0, ONE);
        for _ in 0..100 {
            avg.update(1_000 * ONE, 0, 60);
        }
        assert_eq!(avg.0, ONE, "no time passed, no influence");
        avg.update(3 * ONE, 30, 60);
        assert!(avg.0.abs_diff(2 * ONE) < 100);
        avg.update(5 * ONE, 60, 60);
        assert_eq!(avg.0, 5 * ONE);
    }

    #[test]
    fn conversions_round_down_and_survive_extremes() {
        let price = spot(3, 2);
        assert_eq!(to_lamports(3, price), 4);
        assert_eq!(to_tokens(4, price), Some(2));
        assert_eq!(to_lamports(u64::MAX, spot(u64::MAX, 1)), u64::MAX);
        assert_eq!(to_tokens(1, 0), None);
        assert_eq!(spot(1, 0), 0);
    }

    #[test]
    fn deviation_band_is_five_percent() {
        assert!(is_close(ONE + ONE / 21, ONE) && is_close(ONE - ONE / 21, ONE));
        assert!(!is_close(ONE + ONE / 19, ONE) && !is_close(ONE - ONE / 19, ONE));
        assert!(!is_close(0, 0));
    }
}
