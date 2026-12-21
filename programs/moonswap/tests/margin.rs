mod common;

use anchor_lang::prelude::*;
use common::*;
use moonswap::{constants::*, instructions::OpenParams, price};
use solana_keypair::Keypair;
use solana_signer::Signer as _;

/// Vetted token plus lending pools with 500 SOL and 50 000 TOKEN from one lender.
fn setup() -> (Env, Pubkey, Keypair) {
    let mut env = Env::new();
    let token = env.listed_token();
    let lender = env.trader(0);
    env.create_lend_pool(&WSOL_MINT).unwrap();
    env.create_lend_pool(&token).unwrap();
    env.lend(&lender, &WSOL_MINT, 500 * SOL).unwrap();
    env.lend(&lender, &token, 50_000 * UNIT).unwrap();
    (env, token, lender)
}

fn long(id: u64, collateral: u64, borrow: u64) -> OpenParams {
    OpenParams {
        id,
        is_long: true,
        collateral,
        borrow,
        min_amount_out: 0,
        take_profit: 0,
        stop_loss: 0,
    }
}
fn short(id: u64, collateral: u64, borrow: u64) -> OpenParams {
    OpenParams {
        is_long: false,
        ..long(id, collateral, borrow)
    }
}
fn q64(sol_per_token: f64) -> u128 {
    price::spot((sol_per_token * 1e9) as u64, UNIT)
}

/// Payout of closing now, without rent and tip. The owner pays 5000 lamports per tx.
fn close_payout(env: &mut Env, owner: &Keypair, token: &Pubkey, id: u64) -> u64 {
    let key = owner.pubkey();
    let position = position_pda(&key, id);
    let (a, b) = escrows(&position);
    let held_sol = env.token(&b).amount;
    let deposits: u64 = [position, a, b].iter().map(|k| env.lamports(k)).sum();
    let before = env.lamports(&key);
    env.close(owner, &key, token, id).unwrap();
    for account in [position, a, b] {
        assert!(!env.exists(&account));
    }
    env.lamports(&key) + 5_000 - before - (deposits - held_sol)
}

#[test]
fn long_profits_when_the_price_rises() {
    let (mut env, token, _) = setup();
    let owner = env.trader(10 * SOL);
    let meta = env
        .open(&owner, &token, long(1, 10 * SOL, 20 * SOL))
        .unwrap();
    println!("open: {} CU", meta.compute_units_consumed);
    env.assert_solvent(&token);
    assert_eq!(env.lend_pool(&WSOL_MINT).cash, 480 * SOL);
    assert!(env.balance(&owner.pubkey(), &env.msw) > 0, "fee refund");
    env.whale_buys(&token, 100 * SOL);
    env.advance(3_600);
    let payout = close_payout(&mut env, &owner, &token, 1);
    // Price +21 % at 3x: roughly +60 % on 10 SOL.
    assert!(payout > 15 * SOL && payout < 17 * SOL, "{payout}");
    let lend = env.lend_pool(&WSOL_MINT);
    assert!(lend.cash > 500 * SOL && lend.debt == 0, "interest was paid");
    assert_eq!(env.pool(&token).borrowed_sol, 0);
    env.assert_solvent(&token);
}

#[test]
fn short_profits_when_the_price_falls() {
    let (mut env, token, _) = setup();
    let owner = env.trader(10 * SOL);
    env.open(&owner, &token, short(1, 10 * SOL, 2_000 * UNIT))
        .unwrap();
    env.assert_solvent(&token);
    assert_eq!(env.pool(&token).borrowed_token, 2_000 * UNIT);
    env.whale_sells(&token, 10_000 * UNIT);
    env.advance(3_600);
    let payout = close_payout(&mut env, &owner, &token, 1);
    // 2x short, price about -17 %: roughly +30 %.
    assert!(payout > 12 * SOL && payout < 14 * SOL, "{payout}");
    let lend = env.lend_pool(&token);
    assert!(lend.cash > 50_000 * UNIT && lend.debt == 0);
    env.assert_solvent(&token);
}

#[test]
fn opening_and_closing_at_once_only_costs() {
    let (mut env, token, _) = setup();
    for (id, params) in [long(1, 5 * SOL, 10 * SOL), short(2, 5 * SOL, 1_000 * UNIT)]
        .into_iter()
        .enumerate()
    {
        let owner = env.trader(5 * SOL);
        env.open(&owner, &token, params).unwrap();
        let payout = close_payout(&mut env, &owner, &token, id as u64 + 1);
        assert!(payout < 5 * SOL && payout > 48 * SOL / 10, "{payout}");
    }
}

#[test]
fn limits_are_enforced() {
    let (mut env, token, _) = setup();
    let owner = env.trader(1_000 * SOL);
    let cases = [
        (long(1, 2 * SOL, 8 * SOL + 1), "LeverageTooHigh"),
        (short(1, SOL, 501 * UNIT), "LeverageTooHigh"),
        // Borrowed funds are limited to 10 % of the pool reserve.
        (long(1, 200 * SOL, 101 * SOL), "OpenInterestExceeded"),
        (short(1, 200 * SOL, 10_001 * UNIT), "OpenInterestExceeded"),
        (long(1, 9_999_999, 1_000_000), "ZeroAmount"),
        (long(1, SOL, 0), "ZeroAmount"),
    ];
    for (params, expected) in cases {
        assert_err(env.open(&owner, &token, params), expected);
    }
    let mut greedy = long(1, SOL, SOL);
    greedy.min_amount_out = 200 * UNIT;
    assert_err(env.open(&owner, &token, greedy), "SlippageExceeded");
    // The borrowed asset must match the direction.
    assert_err(
        env.open_with(&owner, &token, long(1, SOL, SOL), &token),
        "InvalidMint",
    );
    // No entry while the price is off its average.
    env.whale_sells(&token, 5_000 * UNIT);
    assert_err(
        env.open(&owner, &token, long(1, SOL, SOL)),
        "PriceDeviation",
    );
    env.advance(MARGIN_WINDOW_SECS as i64);
    // The highest leverage works for a small trade.
    env.open(&owner, &token, long(1, 2 * SOL, 8 * SOL)).unwrap();

    env.set_features(&token, true, false).unwrap();
    assert_err(
        env.open(&owner, &token, long(2, SOL, SOL)),
        "MarginDisabled",
    );
    // Existing positions can still be closed.
    let key = owner.pubkey();
    env.close(&owner, &key, &token, 1).unwrap();
    env.assert_solvent(&token);
}

#[test]
fn healthy_positions_are_safe_from_strangers() {
    let (mut env, token, _) = setup();
    let (owner, keeper) = (env.trader(5 * SOL), env.trader(0));
    let key = owner.pubkey();
    env.open(&owner, &token, long(1, 5 * SOL, 20 * SOL))
        .unwrap();
    assert_err(env.close(&keeper, &key, &token, 1), "TriggerNotReached");

    // Crashing the price for a moment, even in the same transaction, does not help.
    env.mint_to(&token, &keeper.pubkey(), 20_000 * UNIT);
    let crash = env.swap_ix(&keeper, &token, false, 20_000 * UNIT);
    let liquidate = env.close_ix(&keeper.pubkey(), &key, &token, 1, 0);
    assert_err(env.send(&[crash, liquidate], &keeper), "TriggerNotReached");
    assert!(env.exists(&position_pda(&key, 1)));
}

#[test]
fn underwater_longs_are_liquidated() {
    let (mut env, token, _) = setup();
    let (owner, keeper) = (env.trader(5 * SOL), env.trader(0));
    let key = owner.pubkey();
    env.open(&owner, &token, long(1, 5 * SOL, 20 * SOL))
        .unwrap();
    env.whale_sells(&token, 8_500 * UNIT); // about -15 %
                                           // Not while the drop is fresh ...
    assert_err(env.close(&keeper, &key, &token, 1), "TriggerNotReached");
    env.advance(MARGIN_WINDOW_SECS as i64);
    let (before, owner_before) = (env.lamports(&keeper.pubkey()), env.lamports(&key));
    let meta = env.close(&keeper, &key, &token, 1).unwrap();
    println!("liquidation: {} CU", meta.compute_units_consumed);
    let earned = env.lamports(&keeper.pubkey()) + meta.fee - before;
    assert!(earned > KEEPER_TIP_LAMPORTS + SOL / 10, "{earned}");
    // ... and the lenders are paid in full; the owner keeps the rest.
    let lend = env.lend_pool(&WSOL_MINT);
    assert!(lend.cash >= 500 * SOL && lend.debt == 0);
    assert!(env.lamports(&key) > owner_before);
    env.assert_solvent(&token);
}

#[test]
fn underwater_shorts_are_liquidated() {
    let (mut env, token, _) = setup();
    let (owner, keeper) = (env.trader(5 * SOL), env.trader(0));
    let key = owner.pubkey();
    env.open(&owner, &token, short(1, 5 * SOL, 2_000 * UNIT))
        .unwrap();
    env.whale_buys(&token, 110 * SOL); // about +23 %
    env.advance(MARGIN_WINDOW_SECS as i64);
    env.close(&keeper, &key, &token, 1).unwrap();
    let lend = env.lend_pool(&token);
    assert!(lend.cash >= 50_000 * UNIT && lend.debt == 0);
    env.assert_solvent(&token);
}

/// A crash beyond the collateral hits the lenders, but the books stay correct.
#[test]
fn bad_debt_is_carried_by_the_lenders() {
    let (mut env, token, lender) = setup();
    let keeper = env.trader(0);
    let (a, b) = (env.trader(5 * SOL), env.trader(5 * SOL));
    env.open(&a, &token, long(1, 5 * SOL, 20 * SOL)).unwrap();
    env.advance(MARGIN_WINDOW_SECS as i64);
    env.whale_sells(&token, 40_000 * UNIT); // about -50 %
    env.advance(MARGIN_WINDOW_SECS as i64);
    env.close(&keeper, &a.pubkey(), &token, 1).unwrap();
    let lend = env.lend_pool(&WSOL_MINT);
    assert!(lend.debt == 0 && lend.cash < 495 * SOL && lend.cash > 480 * SOL);
    env.assert_solvent(&token);

    env.open(&b, &token, short(1, 5 * SOL, 4_000 * UNIT))
        .unwrap();
    env.whale_buys(&token, 700 * SOL);
    env.advance(MARGIN_WINDOW_SECS as i64);
    env.close(&keeper, &b.pubkey(), &token, 1).unwrap();
    let lend = env.lend_pool(&token);
    assert!(lend.debt == 0 && lend.cash < 50_000 * UNIT);
    env.assert_solvent(&token);

    // Lenders can still take out everything that is left.
    for mint in [WSOL_MINT, token] {
        let shares = env.balance(&lender.pubkey(), &share_mint(&mint));
        env.withdraw(&lender, &mint, shares).unwrap();
        assert!(env.lend_pool(&mint).cash < 2_000);
    }
    env.assert_solvent(&token);
}

#[test]
fn take_profit_and_stop_loss() {
    let (mut env, token, _) = setup();
    let (owner, keeper) = (env.trader(20 * SOL), env.trader(0));
    let key = owner.pubkey();
    let mut with_target = long(1, 5 * SOL, 5 * SOL);
    with_target.take_profit = q64(0.0115);
    env.open(&owner, &token, with_target).unwrap();
    let mut with_stop = short(2, 5 * SOL, 400 * UNIT);
    with_stop.stop_loss = q64(0.0115);
    env.open(&owner, &token, with_stop).unwrap();
    env.open(&owner, &token, long(3, 5 * SOL, 5 * SOL)).unwrap();
    for id in [1, 2, 3] {
        assert_err(env.close(&keeper, &key, &token, id), "TriggerNotReached");
    }
    env.whale_buys(&token, 100 * SOL);
    env.advance(MARGIN_WINDOW_SECS as i64);
    env.close(&keeper, &key, &token, 1).unwrap();
    env.close(&keeper, &key, &token, 2).unwrap();
    assert_err(env.close(&keeper, &key, &token, 3), "TriggerNotReached");

    // Triggers can be added later, but only by the owner.
    let set = |who: &Keypair| {
        let accounts = moonswap::accounts::SetTriggers {
            owner: who.pubkey(),
            position: position_pda(&key, 3),
        };
        let data = moonswap::instruction::SetTriggers {
            take_profit: q64(0.0105),
            stop_loss: 0,
        };
        ix(accounts, data)
    };
    assert_err(env.send(&[set(&keeper)], &keeper), "ConstraintHasOne");
    env.send(&[set(&owner)], &owner).unwrap();
    env.close(&keeper, &key, &token, 3).unwrap();
    env.assert_solvent(&token);
}

#[test]
fn stray_deposits_do_not_lock_a_position() {
    let (mut env, token, _) = setup();
    let owner = env.trader(5 * SOL);
    let key = owner.pubkey();
    env.open(&owner, &token, short(1, 5 * SOL, 500 * UNIT))
        .unwrap();
    env.donate(&token, &escrows(&position_pda(&key, 1)).0, 5);
    env.close(&owner, &key, &token, 1).unwrap();
    assert!(!env.exists(&position_pda(&key, 1)));
}

#[test]
fn lenders_earn_interest_and_cannot_overdraw() {
    let (mut env, token, lender) = setup();
    let owner = env.trader(100 * SOL);
    env.open(&owner, &token, long(1, 20 * SOL, 5 * SOL))
        .unwrap();
    let shares = env.balance(&lender.pubkey(), &share_mint(&WSOL_MINT));
    assert_err(
        env.withdraw(&lender, &WSOL_MINT, shares),
        "InsufficientLiquidity",
    );
    env.advance(SECONDS_PER_YEAR as i64);
    env.close(&owner, &owner.pubkey(), &token, 1).unwrap();
    // 1 % utilization: 5.45 % on 5 SOL
    let earned = env.lend_pool(&WSOL_MINT).cash - 500 * SOL;
    assert!(earned.abs_diff(272_500_000) < 1_000, "{earned}");
    env.withdraw(&lender, &WSOL_MINT, shares).unwrap();
    let balance = env.balance(&lender.pubkey(), &WSOL_MINT);
    assert!(balance > 500 * SOL + earned - 1_000 && balance <= 500 * SOL + earned);
}

/// Random activity of everyone at once: after each step every vault must match the books.
#[test]
fn random_activity_keeps_everything_solvent() {
    let (mut env, token, lender) = setup();
    let (trader, keeper) = (env.trader(2_000 * SOL), env.trader(0));
    let key = trader.pubkey();
    env.mint_to(&token, &key, 200_000 * UNIT);
    let mut seed = 0x2545_F491_4F6C_DD1Du64;
    let mut next = |max: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed % max + 1
    };
    let mut open: Vec<u64> = vec![];
    let (mut opened, mut closed, mut liquidated) = (0, 0, 0);
    for step in 0..160u64 {
        match next(7) {
            1 | 2 => {
                let amount = next(60 * SOL);
                env.buy(&trader, &token, amount).unwrap();
            }
            3 => {
                let amount = next(10_000 * UNIT);
                env.sell(&trader, &token, amount).unwrap();
            }
            4 | 5 => {
                let collateral = next(3 * SOL);
                let leverage = next(4);
                let params = if next(2) == 1 {
                    long(step, collateral, collateral * leverage)
                } else {
                    short(step, collateral, collateral * leverage / 10_000)
                };
                if env.open(&trader, &token, params).is_ok() {
                    open.push(step);
                    opened += 1;
                }
            }
            6 if !open.is_empty() => {
                let id = open.swap_remove(next(open.len() as u64) as usize - 1);
                env.close(&trader, &key, &token, id).unwrap();
                closed += 1;
            }
            _ => {
                let amount = next(SOL);
                env.lend(&lender, &WSOL_MINT, amount).unwrap();
            }
        }
        env.advance(next(90) as i64);
        let before = open.len();
        let price = env.pool(&token).spot_price();
        open.retain(|id| {
            let position = env.position(&key, *id);
            let mint = if position.is_long { WSOL_MINT } else { token };
            let debt = env.lend_pool(&mint).debt_of(position.debt_shares).unwrap();
            !(position.is_below_margin(debt, price, 800)
                && env.close(&keeper, &key, &token, *id).is_ok())
        });
        liquidated += before - open.len();
        env.assert_solvent(&token);
    }
    for id in open {
        env.close(&trader, &key, &token, id).unwrap();
    }
    println!("{opened} opened, {closed} closed, {liquidated} liquidated");
    assert!(opened > 40 && closed > 10 && liquidated > 0);
    env.assert_solvent(&token);
    let pool = env.pool(&token);
    assert_eq!((pool.borrowed_sol, pool.borrowed_token), (0, 0));
    for mint in [WSOL_MINT, token] {
        let lend = env.lend_pool(&mint);
        assert_eq!((lend.debt, lend.debt_shares), (0, 0));
    }
}
