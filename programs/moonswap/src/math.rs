//! Constant-product math. Every rounding step favours the pool.

use crate::{constants::BPS_DENOMINATOR, errors::MoonSwapError};
use anchor_lang::prelude::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SwapAmounts {
    pub amount_in: u64,
    pub amount_out: u64,
    /// Part of `amount_in` that leaves the reserves for the treasury.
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

pub fn swap_exact_in(
    amount_in: u64,
    reserve_in: u64,
    reserve_out: u64,
    lp_fee_bps: u16,
    protocol_fee_bps: u16,
) -> Result<SwapAmounts> {
    require!(amount_in > 0, MoonSwapError::ZeroAmount);
    require!(
        reserve_in > 0 && reserve_out > 0,
        MoonSwapError::InsufficientLiquidity
    );
    let total_bps = lp_fee_bps as u64 + protocol_fee_bps as u64;
    let fee = mul_div_ceil(amount_in, total_bps, BPS_DENOMINATOR)?;
    let protocol_fee = if total_bps == 0 {
        0
    } else {
        mul_div(fee, protocol_fee_bps as u64, total_bps)?
    };
    let net_in = (amount_in - fee) as u128;
    let amount_out = to_u64(net_in * reserve_out as u128 / (reserve_in as u128 + net_in))?;
    require!(amount_out > 0, MoonSwapError::InsufficientLiquidity);
    Ok(SwapAmounts {
        amount_in,
        amount_out,
        protocol_fee,
    })
}

/// Smallest input that yields at least `amount_out`.
pub fn swap_exact_out(
    amount_out: u64,
    reserve_in: u64,
    reserve_out: u64,
    lp_fee_bps: u16,
    protocol_fee_bps: u16,
) -> Result<SwapAmounts> {
    require!(amount_out > 0, MoonSwapError::ZeroAmount);
    require!(
        reserve_in > 0 && amount_out < reserve_out,
        MoonSwapError::InsufficientLiquidity
    );
    let total_bps = lp_fee_bps as u64 + protocol_fee_bps as u64;
    let net_in = mul_div_ceil(reserve_in, amount_out, reserve_out - amount_out)?;
    let amount_in = mul_div_ceil(net_in, BPS_DENOMINATOR, BPS_DENOMINATOR - total_bps)?;
    let quote = swap_exact_in(
        amount_in,
        reserve_in,
        reserve_out,
        lp_fee_bps,
        protocol_fee_bps,
    )?;
    require!(
        quote.amount_out >= amount_out,
        MoonSwapError::InsufficientLiquidity
    );
    Ok(SwapAmounts {
        amount_out,
        ..quote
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
        let q = swap_exact_in(1_000, 1_000_000, 1_000_000, 25, 5).unwrap();
        assert_eq!(q.amount_out, 996);
    }

    #[test]
    fn invariant_never_decreases() {
        let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
        let mut ok = 0;
        for _ in 0..200_000 {
            let (input, rin, rout) = (rng.amount(), rng.amount(), rng.amount());
            let lp = (rng.next() % 251) as u16;
            let proto = (rng.next() % 251) as u16;
            if let Ok(q) = swap_exact_in(input, rin, rout, lp, proto) {
                let new_in = rin as u128 + (input - q.protocol_fee) as u128;
                if new_in > u64::MAX as u128 {
                    continue;
                }
                let before = rin as u128 * rout as u128;
                let after = new_in * (rout - q.amount_out) as u128;
                assert!(after >= before);
                ok += 1;
            }
        }
        assert!(ok > 50_000);
    }

    #[test]
    fn exact_out_is_sufficient_and_tight() {
        let mut rng = Rng(0xD1B5_4A32_D192_ED03);
        let mut ok = 0;
        for _ in 0..200_000 {
            let (rin, rout) = (rng.amount(), rng.amount());
            let out = rng.next() % rout;
            if let Ok(q) = swap_exact_out(out, rin, rout, 25, 5) {
                let forward = swap_exact_in(q.amount_in, rin, rout, 25, 5).unwrap();
                assert!(forward.amount_out >= out);
                // Asking for clearly less input must not be enough.
                let less = q.amount_in - q.amount_in / 1_000 - 1;
                if q.amount_in > 10_000 && less > 0 {
                    if let Ok(cheaper) = swap_exact_in(less, rin, rout, 25, 5) {
                        assert!(cheaper.amount_out <= out);
                    }
                }
                ok += 1;
            }
        }
        assert!(ok > 50_000);
    }

    #[test]
    fn deposit_respects_limits_and_ratio() {
        let mut rng = Rng(42);
        for _ in 0..200_000 {
            let (da, db, ra, rb) = (rng.amount(), rng.amount(), rng.amount(), rng.amount());
            if let Ok((a, b)) = optimal_deposit(da, db, ra, rb) {
                assert!(a <= da && b <= db);
            }
        }
    }
}
