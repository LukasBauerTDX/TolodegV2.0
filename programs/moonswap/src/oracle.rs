//! Fixed-window time-weighted average price, after Uniswap v2's
//! `ExampleOracleSimple`. Prices are Q64.64.

use anchor_lang::prelude::*;

#[derive(
    AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, Debug, Default, PartialEq, Eq,
)]
pub struct Oracle {
    pub window_start: i64,
    pub last_update: i64,
    /// Sum of price * seconds since `window_start`.
    pub accumulator_a: u128,
    pub accumulator_b: u128,
    /// Average of the last completed window: value of one A in B (and vice versa).
    /// Zero means "not available".
    pub twap_a: u128,
    pub twap_b: u128,
}

impl Oracle {
    pub fn accrue(&mut self, reserve_a: u64, reserve_b: u64, now: i64, window: i64) {
        if self.last_update == 0 || reserve_a == 0 || reserve_b == 0 {
            *self = Self {
                window_start: now,
                last_update: now,
                ..Self::default()
            };
            return;
        }
        let dt = now.saturating_sub(self.last_update);
        if dt <= 0 {
            return;
        }
        let add = |acc: u128, num: u64, den: u64| {
            (((num as u128) << 64) / den as u128)
                .checked_mul(dt as u128)
                .and_then(|x| acc.checked_add(x))
        };
        match (
            add(self.accumulator_a, reserve_b, reserve_a),
            add(self.accumulator_b, reserve_a, reserve_b),
        ) {
            (Some(a), Some(b)) => {
                self.accumulator_a = a;
                self.accumulator_b = b;
                self.last_update = now;
            }
            // Only reachable with absurd ratios. Fail closed: no price, no reward.
            _ => {
                *self = Self {
                    window_start: now,
                    last_update: now,
                    ..Self::default()
                };
                return;
            }
        }
        let elapsed = now - self.window_start;
        if elapsed >= window {
            self.twap_a = self.accumulator_a / elapsed as u128;
            self.twap_b = self.accumulator_b / elapsed as u128;
            self.accumulator_a = 0;
            self.accumulator_b = 0;
            self.window_start = now;
        }
    }

    /// floor(amount * price)
    pub fn apply(price: u128, amount: u64) -> Option<u128> {
        let amount = amount as u128;
        let whole = (price >> 64) * amount;
        let fraction = ((price & u64::MAX as u128) * amount) >> 64;
        whole.checked_add(fraction)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn averages_over_time_not_over_updates() {
        let mut o = Oracle::default();
        o.accrue(100, 100, 1_000, 600);
        assert_eq!(o.twap_a, 0);
        o.accrue(100, 100, 1_300, 600); // 300 s at price 1
        o.accrue(100, 300, 1_600, 600); // 300 s at price 3
        assert_eq!(o.twap_a, 2u128 << 64);
        assert_eq!(Oracle::apply(o.twap_a, 7), Some(14));
    }

    #[test]
    fn same_timestamp_has_no_influence() {
        let mut o = Oracle::default();
        o.accrue(100, 100, 1_000, 600);
        o.accrue(100, 100, 1_600, 600);
        let before = o;
        o.accrue(1, u64::MAX, 1_600, 600);
        assert_eq!(o, before);
    }

    #[test]
    fn overflow_disables_the_price() {
        let mut o = Oracle::default();
        o.accrue(1, u64::MAX, 1_000, 60);
        o.accrue(1, u64::MAX, 1_100, 60);
        assert_eq!((o.twap_a, o.twap_b), (0, 0));
    }
}
