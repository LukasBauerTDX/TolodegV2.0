mod common;

use anchor_lang::prelude::*;
use common::*;
use moonswap::{constants::*, instruction::PlaceOrder, price};
use solana_signer::Signer as _;

fn limit(id: u64, is_buy: bool, amount_in: u64, min_amount_out: u64) -> PlaceOrder {
    PlaceOrder {
        id,
        is_buy,
        amount_in,
        min_amount_out,
        stop_price: 0,
    }
}

/// Lamports per token base unit in Q64.64 from SOL per TOKEN.
fn q64(sol_per_token: f64) -> u128 {
    price::spot((sol_per_token * 1e9) as u64, UNIT)
}

#[test]
fn limit_buy_waits_for_its_price() {
    let mut env = Env::new();
    let token = env.listed_token();
    let (owner, keeper) = (env.trader(10 * SOL), env.trader(0));
    let key = owner.pubkey();
    // Price is 0.01 SOL. Buy 1100 TOKEN for 10 SOL, i.e. at about 0.0091.
    env.place_order(&owner, &token, limit(1, true, 10 * SOL, 1_100 * UNIT))
        .unwrap();
    assert_eq!(env.balance(&key, &WSOL_MINT), 0);
    assert_err(
        env.execute_order(&keeper, &key, &token, 1),
        "SlippageExceeded",
    );

    env.whale_sells(&token, 8_000 * UNIT);
    let (keeper_before, owner_before) = (env.lamports(&keeper.pubkey()), env.lamports(&key));
    let meta = env.execute_order(&keeper, &key, &token, 1).unwrap();
    println!("execute order: {} CU", meta.compute_units_consumed);
    assert!(env.balance(&key, &token) >= 1_100 * UNIT);
    assert!(
        env.balance(&key, &env.msw) > 0,
        "fee refund goes to the owner"
    );
    assert_eq!(
        env.lamports(&keeper.pubkey()),
        keeper_before + KEEPER_TIP_LAMPORTS - meta.fee
    );
    // All rent returns, nothing is left behind.
    assert!(env.lamports(&key) > owner_before);
    let order = order_pda(&key, 1);
    for account in [order, escrows(&order).0, escrows(&order).1] {
        assert!(!env.exists(&account));
    }
    env.assert_solvent(&token);
    assert!(env.execute_order(&keeper, &key, &token, 1).is_err());
}

#[test]
fn orders_pay_the_limit_fee() {
    let mut env = Env::new();
    let token = env.listed_token();
    let (owner, keeper) = (env.trader(10 * SOL), env.trader(0));
    let before = env.pool(&token);
    env.place_order(&owner, &token, limit(1, true, 10 * SOL, UNIT))
        .unwrap();
    env.execute_order(&keeper, &owner.pubkey(), &token, 1)
        .unwrap();
    let after = env.pool(&token);
    let lp = after.lp_fees - before.lp_fees;
    let protocol = after.protocol_fees - before.protocol_fees;
    // 0.1 %, split like the fee of a market order (25 : 5, rounded up for the liquidity providers).
    assert_eq!((lp + protocol, protocol), (SOL / 100, SOL / 1_000));
}

#[test]
fn limit_sell_pays_native_sol() {
    let mut env = Env::new();
    let token = env.listed_token();
    let (owner, keeper) = (env.trader(0), env.trader(0));
    let key = owner.pubkey();
    env.mint_to(&token, &key, 1_000 * UNIT);
    env.place_order(&owner, &token, limit(7, false, 1_000 * UNIT, 11 * SOL))
        .unwrap();
    assert_err(
        env.execute_order(&keeper, &key, &token, 7),
        "SlippageExceeded",
    );
    env.whale_buys(&token, 100 * SOL);
    let before = env.lamports(&key);
    env.execute_order(&keeper, &key, &token, 7).unwrap();
    assert!(env.lamports(&key) - before >= 11 * SOL);
    env.assert_solvent(&token);
}

#[test]
fn stop_loss_needs_a_lasting_price_move() {
    let mut env = Env::new();
    let token = env.listed_token();
    let (owner, keeper) = (env.trader(0), env.trader(0));
    let key = owner.pubkey();
    env.mint_to(&token, &key, 100 * UNIT);
    let mut order = limit(1, false, 100 * UNIT, SOL / 2);
    order.stop_price = q64(0.009);
    env.place_order(&owner, &token, order).unwrap();
    assert_err(
        env.execute_order(&keeper, &key, &token, 1),
        "TriggerNotReached",
    );
    // The price drops to about 0.0083, but has not lasted yet.
    env.whale_sells(&token, 10_000 * UNIT);
    assert_err(
        env.execute_order(&keeper, &key, &token, 1),
        "TriggerNotReached",
    );
    env.advance(STOP_WINDOW_SECS as i64);
    env.execute_order(&keeper, &key, &token, 1).unwrap();
}

#[test]
fn stop_buy_triggers_upwards() {
    let mut env = Env::new();
    let token = env.listed_token();
    let (owner, keeper) = (env.trader(SOL), env.trader(0));
    let key = owner.pubkey();
    let mut order = limit(1, true, SOL, 70 * UNIT);
    order.stop_price = q64(0.011);
    env.place_order(&owner, &token, order).unwrap();
    env.advance(STOP_WINDOW_SECS as i64);
    assert_err(
        env.execute_order(&keeper, &key, &token, 1),
        "TriggerNotReached",
    );
    env.whale_buys(&token, 60 * SOL);
    env.advance(STOP_WINDOW_SECS as i64);
    env.execute_order(&keeper, &key, &token, 1).unwrap();
}

#[test]
fn cancelling_returns_everything() {
    let mut env = Env::new();
    let token = env.listed_token();
    let owner = env.trader(10 * SOL);
    let mallory = env.trader(0);
    let key = owner.pubkey();
    env.mint_to(&token, &key, 500 * UNIT);
    let (sol, tokens) = (env.lamports(&key), env.balance(&key, &token));
    env.place_order(&owner, &token, limit(1, true, 10 * SOL, 2_000 * UNIT))
        .unwrap();
    env.place_order(&owner, &token, limit(2, false, 500 * UNIT, 100 * SOL))
        .unwrap();
    assert_err(
        env.cancel_order(&mallory, &key, &token, 1),
        "ConstraintHasOne",
    );
    // A stray deposit must not lock the order.
    env.donate(&token, &escrows(&order_pda(&key, 2)).0, 5);
    env.cancel_order(&owner, &key, &token, 1).unwrap();
    env.cancel_order(&owner, &key, &token, 2).unwrap();
    assert_eq!(env.balance(&key, &token), tokens + 5);
    // 10 SOL come back unwrapped; only four network fees are gone.
    assert_eq!(env.lamports(&key), sol + 10 * SOL - 4 * 5_000);
}
