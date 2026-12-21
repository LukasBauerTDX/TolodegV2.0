//! Constant-product math for TOKEN/SOL pools. The fee is always taken in SOL: from the
//! input of a buy and from the output of a sell. Every rounding step favours the pool.

use crate::{constants::BPS_DENOMINATOR, errors::MoonSwapError};
use anchor_lang::prelude::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Fees {
    pub lp_bps: u16,
    pub protocol_bps: u16,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Amount {
    ExactIn(u64),
    ExactOut(u64),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Quote {
    /// SOL the trader pays (buy) or receives (sell), i.e. including the fee effect.
    pub sol: u64,
    pub token: u64,
    /// Total fee in lamports ...
    pub fee: u64,
    /// ... and the part of it that goes to the treasury instead of the LPs.
    pub protocol_fee: u64,
}

fn to_u64(value: u128) -> Result<u64> {
    u64::try_from(value).map_err(|_| error!(MoonSwapError::MathOverflow))
}

/// floor(a * b / c)
pub fn mul_div(a: u64, b: u64, c: u64) -> Result<u64> {
    require!(c != 0, MoonSwapError::MathOverflow);
    to_u64(a as u128 * b as u128 / c as u128)
}

/// ceil(a * b / c)
pub fn mul_div_ceil(a: u64, b: u64, c: u64) -> Result<u64> {
    require!(c != 0, MoonSwapError::MathOverflow);
    to_u64((a as u128 * b as u128).div_ceil(c as u128))
}

pub fn integer_sqrt(n: u128) -> u64 {
    // sqrt(u128::MAX) < 2^64, so the cast is lossless.
    n.isqrt() as u64
}

impl Fees {
    fn total(&self) -> u64 {
        self.lp_bps as u64 + self.protocol_bps as u64
    }

    fn split(&self, fee: u64) -> Result<u64> {
        if self.total() == 0 {
            return Ok(0);
        }
        mul_div(fee, self.protocol_bps as u64, self.total())
    }
}

/// floor(input * reserve_out / (reserve_in + input))
fn curve_out(input: u64, reserve_in: u64, reserve_out: u64) -> Result<u64> {
    to_u64(input as u128 * reserve_out as u128 / (reserve_in as u128 + input as u128))
}

/// Smallest input for which `curve_out` yields at least `output`.
fn curve_in(output: u64, reserve_in: u64, reserve_out: u64) -> Result<u64> {
    require!(output < reserve_out, MoonSwapError::InsufficientLiquidity);
    mul_div_ceil(reserve_in, output, reserve_out - output)
}

/// SOL -> token
pub fn quote_buy(
    amount: Amount,
    reserve_sol: u64,
    reserve_token: u64,
    fees: Fees,
) -> Result<Quote> {
    require!(
        reserve_sol > 0 && reserve_token > 0,
        MoonSwapError::InsufficientLiquidity
    );
    let sol = match amount {
        Amount::ExactIn(sol) => sol,
        Amount::ExactOut(token) => {
            let net = curve_in(token, reserve_sol, reserve_token)?;
            mul_div_ceil(net, BPS_DENOMINATOR, BPS_DENOMINATOR - fees.total())?
        }
    };
    let fee = mul_div_ceil(sol, fees.total(), BPS_DENOMINATOR)?;
    let available = curve_out(sol - fee, reserve_sol, reserve_token)?;
    let token = match amount {
        Amount::ExactIn(_) => available,
        Amount::ExactOut(token) => {
            require!(available >= token, MoonSwapError::MathOverflow);
            token
        }
    };
    finish(sol, token, fee, fees)
}

/// token -> SOL
pub fn quote_sell(
    amount: Amount,
    reserve_sol: u64,
    reserve_token: u64,
    fees: Fees,
) -> Result<Quote> {
    require!(
        reserve_sol > 0 && reserve_token > 0,
        MoonSwapError::InsufficientLiquidity
    );
    let (token, gross) = match amount {
        Amount::ExactIn(token) => (token, curve_out(token, reserve_token, reserve_sol)?),
        Amount::ExactOut(sol) => {
            let gross = mul_div_ceil(sol, BPS_DENOMINATOR, BPS_DENOMINATOR - fees.total())?;
            (curve_in(gross, reserve_token, reserve_sol)?, gross)
        }
    };
    let fee = mul_div_ceil(gross, fees.total(), BPS_DENOMINATOR)?;
    let sol = match amount {
        Amount::ExactIn(_) => gross - fee,
        Amount::ExactOut(sol) => sol,
    };
    finish(sol, token, fee, fees)
}

fn finish(sol: u64, token: u64, fee: u64, fees: Fees) -> Result<Quote> {
    require!(sol > 0 && token > 0, MoonSwapError::ZeroAmount);
    Ok(Quote {
        sol,
        token,
        fee,
        protocol_fee: fees.split(fee)?,
    })
}

/// Largest deposit that fits the desired amounts at the current pool ratio.
pub fn optimal_deposit(
    desired_a: u64,
    desired_b: u64,
    reserve_a: u64,
    reserve_b: u64,
) -> Result<(u64, u64)> {
    let b_for_a = (desired_a as u128 * reserve_b as u128).div_ceil(reserve_a as u128);
    if b_for_a <= desired_b as u128 {
        return Ok((desired_a, b_for_a as u64));
    }
    let a_for_b = mul_div_ceil(desired_b, reserve_a, reserve_b)?;
    Ok((a_for_b.min(desired_a), desired_b))
}

#[cfg(test)]
mod tests {
    use super::*;

    const FEES: Fees = Fees {
        lp_bps: 25,
        protocol_bps: 5,
    };

    /// Deterministic xorshift, so failures reproduce.
    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0
        }
        /// Values spread over all magnitudes, not only huge ones.
        fn amount(&mut self) -> u64 {
            let shift = self.next() % 64;
            (self.next() >> shift).max(1)
        }
    }

    #[test]
    fn matches_uniswap_v2_formula() {
        // 1000 in, 0.30 % fee, 1e6/1e6 reserves => 997 * 1e6 / 1_000_997 = 996
        let q = quote_buy(Amount::ExactIn(1_000), 1_000_000, 1_000_000, FEES).unwrap();
        assert_eq!((q.token, q.fee), (996, 3));
        // 1000 * 1e6 / 1_001_000 = 999 gross, 3 lamports fee
        let q = quote_sell(Amount::ExactIn(1_000), 1_000_000, 1_000_000, FEES).unwrap();
        assert_eq!((q.sol, q.fee), (996, 3));
    }

    #[test]
    fn invariant_never_decreases() {
        let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
        let mut ok = 0;
        for i in 0..400_000 {
            let (value, sol, token) = (rng.amount(), rng.amount(), rng.amount());
            let fees = Fees {
                lp_bps: (rng.next() % 251) as u16,
                protocol_bps: (rng.next() % 251) as u16,
            };
            let amount = if i % 4 < 2 {
                Amount::ExactIn(value)
            } else {
                Amount::ExactOut(value)
            };
            let before = sol as u128 * token as u128;
            let after = if i % 2 == 0 {
                let Ok(q) = quote_buy(amount, sol, token, fees) else {
                    continue;
                };
                let new_sol = sol as u128 + (q.sol - q.fee) as u128;
                new_sol.checked_mul((token - q.token) as u128)
            } else {
                let Ok(q) = quote_sell(amount, sol, token, fees) else {
                    continue;
                };
                assert!(q.sol + q.fee <= sol);
                let new_token = token as u128 + q.token as u128;
                new_token.checked_mul((sol - q.sol - q.fee) as u128)
            };
            assert!(after.unwrap() >= before);
            ok += 1;
        }
        assert!(ok > 50_000, "{ok}");
    }

    #[test]
    fn exact_out_is_sufficient_and_tight() {
        let mut rng = Rng(0xD1B5_4A32_D192_ED03);
        let mut ok = 0;
        for i in 0..200_000 {
            let (sol, token) = (rng.amount(), rng.amount());
            let quote = |amount| {
                if i % 2 == 0 {
                    quote_buy(amount, sol, token, FEES).map(|q| (q.sol, q.token))
                } else {
                    quote_sell(amount, sol, token, FEES).map(|q| (q.token, q.sol))
                }
            };
            let want = rng.next() % if i % 2 == 0 { token } else { sol };
            if let Ok((input, output)) = quote(Amount::ExactOut(want)) {
                assert_eq!(output, want);
                assert!(quote(Amount::ExactIn(input)).unwrap().1 >= want);
                // Clearly less input must not be enough.
                if input > 10_000 {
                    let less = input - input / 1_000 - 1;
                    if let Ok((_, cheaper)) = quote(Amount::ExactIn(less)) {
                        assert!(cheaper <= want);
                    }
                }
                ok += 1;
            }
        }
        assert!(ok > 50_000, "{ok}");
    }

    #[test]
    fn deposit_respects_limits() {
        let mut rng = Rng(42);
        for _ in 0..200_000 {
            let (da, db, ra, rb) = (rng.amount(), rng.amount(), rng.amount(), rng.amount());
            if let Ok((a, b)) = optimal_deposit(da, db, ra, rb) {
                assert!(a <= da && b <= db);
            }
        }
    }
}
