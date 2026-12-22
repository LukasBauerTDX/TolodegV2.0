//! Trades whose liquidity comes from outside: fee settlement and orders without a pool.
mod common;

use anchor_lang::prelude::*;
use common::*;
use moonswap::{constants::*, instruction::PlaceOrder};
use solana_signer::Signer as _;

const NETWORK_FEE: u64 = 5_000;

fn limit(id: u64, is_buy: bool, amount_in: u64, min_amount_out: u64) -> PlaceOrder {
    PlaceOrder {
        id,
        is_buy,
        amount_in,
        min_amount_out,
        stop_price: 0,
    }
}
/// SOL that stakers and treasury have received.
fn collected(env: &Env) -> (u64, u64) {
    (
        env.token(&pda(&[STAKE_REWARDS_SEED])).amount,
        env.lamports(&env.treasury.pubkey()),
    )
}

#[test]
fn a_paid_fee_is_split_and_refunded() {
    let mut env = Env::new();
    let user = env.trader(0);
    let key = user.pubkey();
    env.pay_fee(&user, SOL / 100).unwrap(); // opens all accounts and fills the treasury
    let (before, msw) = (env.lamports(&key), env.balance(&key, &env.msw));
    let (stakers, treasury) = collected(&env);
    let meta = env.pay_fee(&user, 30_000_000).unwrap();
    println!("pay fee: {} CU", meta.compute_units_consumed);
    assert_eq!(env.lamports(&key), before - 30_000_000 - NETWORK_FEE);
    assert_eq!(
        collected(&env),
        (stakers + 15_000_000, treasury + 15_000_000)
    );
    // 0.03 SOL are worth 30 MSW at 0.001 SOL.
    let refund = env.balance(&key, &env.msw) - msw;
    assert!(refund.abs_diff(30 * MSW_UNIT) <= 5, "{refund}");
    assert_err(env.pay_fee(&user, 0), "ZeroAmount");
}

#[test]
fn an_empty_treasury_does_not_block_trading() {
    let mut env = Env::new();
    let user = env.trader(0);
    let (stakers, _) = collected(&env);
    env.pay_fee(&user, 1_000).unwrap();
    assert_eq!(collected(&env), (stakers + 1_000, 0));
}

#[test]
fn the_treasury_can_trade_too() {
    let mut env = Env::new();
    let (admin, user) = (env.admin.insecure_clone(), env.trader(0));
    let token = env.create_mint(6);
    let mut params = env.config().params;
    params.treasury = user.pubkey();
    env.update_config(&admin, params).unwrap();
    env.pay_fee(&user, SOL).unwrap();
    // Owner, keeper and treasury in one
    env.wrap_sol(&user.pubkey(), SOL);
    env.place_order_in(&user, &token, None, limit(1, true, SOL, UNIT))
        .unwrap();
    env.mint_to(&token, &user.pubkey(), UNIT);
    env.fill_order(&user, &user.pubkey(), &token, 1, UNIT)
        .unwrap();
    assert_eq!(env.balance(&user.pubkey(), &token), UNIT);
}

#[test]
fn refunds_of_paid_fees_respect_the_daily_cap() {
    let mut env = Env::new();
    let admin = env.admin.insecure_clone();
    let mut params = env.config().params;
    params.daily_refund_cap = 10 * MSW_UNIT;
    env.update_config(&admin, params).unwrap();
    let user = env.trader(0);
    env.pay_fee(&user, SOL).unwrap();
    assert_eq!(env.balance(&user.pubkey(), &env.msw), 10 * MSW_UNIT);
}

#[test]
fn buy_order_for_a_token_without_pool() {
    let mut env = Env::new();
    let token = env.create_mint(6);
    let (owner, keeper) = (env.trader(10 * SOL), env.trader(0));
    let (key, keeper_key) = (owner.pubkey(), keeper.pubkey());
    let msw = env.msw;
    env.create_ata(&key, &msw);
    env.fund_treasury();
    let owner_before = env.lamports(&key);
    env.place_order_in(&owner, &token, None, limit(1, true, 10 * SOL, 500 * UNIT))
        .unwrap();
    env.mint_to(&token, &keeper_key, 600 * UNIT);

    assert_err(
        env.fill_order(&keeper, &key, &token, 1, 500 * UNIT - 1),
        "SlippageExceeded",
    );
    let (before, fees) = (env.lamports(&keeper_key), collected(&env));
    let meta = env
        .fill_order(&keeper, &key, &token, 1, 510 * UNIT)
        .unwrap();
    println!("fill order: {} CU", meta.compute_units_consumed);
    assert_eq!(env.balance(&key, &token), 510 * UNIT);
    // 0.3 % fee, everything else of the escrow and the tip go to the keeper.
    let fee = 3 * SOL / 100;
    assert_eq!(
        env.lamports(&keeper_key),
        before + 10 * SOL - fee + KEEPER_TIP_LAMPORTS - NETWORK_FEE
    );
    let now = collected(&env);
    assert_eq!((now.0 - fees.0, now.1 - fees.1), (fee / 2, fee / 2));
    assert!(env.balance(&key, &msw).abs_diff(30 * MSW_UNIT) <= 5);
    // All rent is back with the owner.
    assert_eq!(
        env.lamports(&key),
        owner_before - KEEPER_TIP_LAMPORTS - NETWORK_FEE
    );
    let order = order_pda(&key, 1);
    for account in [order, escrows(&order).0, escrows(&order).1] {
        assert!(!env.exists(&account));
    }
    assert!(env
        .fill_order(&keeper, &key, &token, 1, 510 * UNIT)
        .is_err());
}

#[test]
fn sell_order_for_a_token_without_pool() {
    let mut env = Env::new();
    let token = env.create_mint(6);
    let (owner, keeper) = (env.trader(0), env.trader(0));
    let (key, keeper_key) = (owner.pubkey(), keeper.pubkey());
    env.mint_to(&token, &key, 500 * UNIT);
    env.place_order_in(&owner, &token, None, limit(1, false, 500 * UNIT, 9_970_000))
        .unwrap();
    env.create_ata(&keeper_key, &token);
    env.fund_treasury();
    let (before, owner_before, fees) = (
        env.lamports(&keeper_key),
        env.lamports(&key),
        collected(&env),
    );
    env.fill_order(&keeper, &key, &token, 1, 9_970_000).unwrap();
    assert_eq!(env.balance(&keeper_key, &token), 500 * UNIT);
    assert_eq!(env.balance(&key, &token), 0);
    // 0.3 % of the gross amount of 10 000 000 lamports.
    assert_eq!(
        env.lamports(&keeper_key),
        before + KEEPER_TIP_LAMPORTS - 10_000_000 - NETWORK_FEE
    );
    let now = collected(&env);
    assert_eq!(now.0 + now.1 - fees.0 - fees.1, 30_000);
    assert!(env.lamports(&key) > owner_before + 9_970_000);
}

#[test]
fn outside_liquidity_can_also_fill_orders_of_a_pool() {
    let mut env = Env::new();
    let token = env.listed_token();
    let (owner, keeper) = (env.trader(10 * SOL), env.trader(0));
    let key = owner.pubkey();
    env.place_order(&owner, &token, limit(1, true, SOL, 200 * UNIT))
        .unwrap();
    env.mint_to(&token, &keeper.pubkey(), 200 * UNIT);
    env.fill_order(&keeper, &key, &token, 1, 200 * UNIT)
        .unwrap();
    assert_eq!(env.balance(&key, &token), 200 * UNIT);
    env.assert_solvent(&token);

    // Stop orders follow the price of the pool, which nothing here proves.
    let mut stop = limit(2, true, SOL, 1);
    stop.stop_price = 1;
    env.place_order(&owner, &token, stop).unwrap();
    assert_err(
        env.fill_order(&keeper, &key, &token, 2, 200 * UNIT),
        "TriggerNotReached",
    );
}

#[test]
fn orders_without_pool_are_limited_to_what_can_be_filled() {
    let mut env = Env::new();
    let (token, other) = (env.create_mint(6), env.create_mint(6));
    let (owner, keeper) = (env.trader(10 * SOL), env.trader(0));
    let key = owner.pubkey();
    let mut stop = limit(1, true, SOL, UNIT);
    stop.stop_price = 1;
    assert_err(
        env.place_order_in(&owner, &token, None, stop),
        "StopNeedsPool",
    );
    let taxed = env.create_transfer_fee_mint();
    assert_err(
        env.place_order_in(&owner, &taxed, None, limit(1, true, SOL, UNIT)),
        "UnsupportedMintExtension",
    );

    // Another token does not count, however much of it is offered.
    env.place_order_in(&owner, &token, None, limit(1, true, SOL, UNIT))
        .unwrap();
    env.create_ata(&key, &other);
    env.mint_to(&other, &keeper.pubkey(), 100 * UNIT);
    assert_err(
        env.fill_order(&keeper, &key, &other, 1, 100 * UNIT),
        "ConstraintHasOne",
    );
    let before = env.lamports(&key);
    env.cancel_order(&owner, &key, &token, 1).unwrap();
    assert!(env.lamports(&key) > before + SOL - NETWORK_FEE);
}
