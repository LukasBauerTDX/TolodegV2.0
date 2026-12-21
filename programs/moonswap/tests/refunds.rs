//! The trading fee is paid in SOL and comes back in MSW.
mod common;

use anchor_lang::prelude::*;
use common::*;
use moonswap::{constants::*, state::Pool};
use solana_keypair::Keypair;
use solana_signer::Signer as _;

/// What `lamports` are worth in MSW according to the untouched reference pool.
fn in_msw(reference: &Pool, lamports: u64) -> u64 {
    (lamports as u128 * reference.reserve_token as u128 / reference.reserve_sol as u128) as u64
}

/// Price rounding may cost a few base units, never add any.
#[track_caller]
fn assert_refund(actual: u64, expected: u64) {
    assert!(
        actual <= expected && expected - actual <= 5,
        "refund {actual}, expected {expected}"
    );
}

fn msw_of(env: &Env, user: &Keypair) -> u64 {
    env.balance(&user.pubkey(), &env.msw)
}

#[test]
fn refunds_exactly_the_trading_fee() {
    let mut env = Env::new();
    let token = env.listed_token();
    let (msw, user) = (env.msw, env.trader(10 * SOL));
    let reference = env.pool(&msw);
    let meta = env.buy(&user, &token, 10 * SOL).unwrap();
    println!("swap: {} CU", meta.compute_units_consumed);
    // 0.30 % of 10 SOL = 0.03 SOL = 30 MSW
    assert_eq!(in_msw(&reference, 30_000_000), 30 * MSW_UNIT);
    assert_refund(msw_of(&env, &user), 30 * MSW_UNIT);
    assert_eq!(env.config().refunded_total, msw_of(&env, &user));

    // Selling: 0.30 % of the gross proceeds.
    let (before, tokens) = (msw_of(&env, &user), env.balance(&user.pubkey(), &token));
    env.sell(&user, &token, tokens).unwrap();
    let received = env.balance(&user.pubkey(), &WSOL_MINT) as u128;
    let fee = (received * 30 / 9_970) as u64;
    let refund = msw_of(&env, &user) - before;
    assert!(refund.abs_diff(in_msw(&reference, fee)) < 2_000, "{refund}");
}

#[test]
fn trading_msw_itself_is_refunded_at_the_old_price() {
    let mut env = Env::new();
    let (msw, user) = (env.msw, env.trader(100 * SOL));
    let before = env.pool(&msw);
    env.buy(&user, &msw, 100 * SOL).unwrap();
    env.assert_solvent(&msw);
    let bought = before.reserve_token - env.pool(&msw).reserve_token;
    assert_refund(msw_of(&env, &user) - bought, in_msw(&before, 3 * SOL / 10));
}

#[test]
fn token_to_token_goes_through_sol() {
    let mut env = Env::new();
    let (token, other) = (env.listed_token(), env.listed_token());
    let (msw, user) = (env.msw, env.trader(0));
    env.mint_to(&token, &user.pubkey(), 1_000 * UNIT);
    env.create_ata(&user.pubkey(), &other);
    let out = pool_pda(&other);
    let order = |env: &Env, min_amount_out| {
        let accounts = moonswap::accounts::TwoHop {
            user: user.pubkey(),
            config: config_pda(),
            market: env.market(&token),
            pool_out: out,
            token_mint: other,
            vault_token: vault_pda(&out, &other),
            vault_sol: vault_pda(&out, &WSOL_MINT),
            user_in: env.ata(&user.pubkey(), &token),
            user_out: env.ata(&user.pubkey(), &other),
            refunds: env.refunds(&user.pubkey()),
            token_program: anchor_spl::token::ID,
            token_2022_program: anchor_spl::token_2022::ID,
        };
        let data = moonswap::instruction::SwapTwoHop {
            amount_in: 1_000 * UNIT,
            min_amount_out,
        };
        ix(accounts, data)
    };
    let greedy = order(&env, 1_000 * UNIT);
    assert_err(env.send(&[greedy], &user), "SlippageExceeded");
    let reference = env.pool(&msw);
    let fair = order(&env, 970 * UNIT);
    let meta = env.send(&[fair], &user).unwrap();
    println!("two hops: {} CU", meta.compute_units_consumed);
    env.assert_solvent(&token);
    env.assert_solvent(&other);
    // Both hops charge about 0.03 SOL.
    let refund = msw_of(&env, &user);
    let expected = in_msw(&reference, 59_300_000);
    assert!(refund.abs_diff(expected) < expected / 100, "{refund}");
}

#[test]
fn only_vetted_pools_refund() {
    let mut env = Env::new();
    let token = env.listed_token();
    env.set_features(&token, false, false).unwrap();
    let user = env.trader(SOL);
    env.buy(&user, &token, SOL).unwrap();
    assert_eq!(msw_of(&env, &user), 0);
}

#[test]
fn daily_cap_limits_and_resets() {
    let mut env = Env::new();
    let token = env.listed_token();
    let admin = env.admin.insecure_clone();
    let mut params = env.config().params;
    params.daily_refund_cap = 5 * MSW_UNIT;
    env.update_config(&admin, params).unwrap();
    let user = env.trader(10 * SOL);
    for _ in 0..3 {
        // Each would refund 3 MSW; the swap itself always goes through.
        env.buy(&user, &token, SOL).unwrap();
    }
    assert_eq!(msw_of(&env, &user), 5 * MSW_UNIT);
    env.advance(SECONDS_PER_DAY);
    env.buy(&user, &token, SOL).unwrap();
    assert!(msw_of(&env, &user) > 7 * MSW_UNIT);
}

#[test]
fn empty_vault_does_not_block_trading() {
    let mut env = Env::bare();
    env.initialize().unwrap();
    let (msw, admin) = (env.msw, env.admin.insecure_clone());
    env.create_pool(&msw).unwrap();
    env.add_liquidity(&admin, &msw, 1_000_000 * MSW_UNIT, 1_000 * SOL)
        .unwrap();
    env.set_reference_pool(&msw).unwrap();
    env.set_features(&msw, true, false).unwrap();
    let user = env.trader(SOL);
    env.buy(&user, &msw, SOL).unwrap();
    assert_eq!(env.config().refunded_total, 0);
    assert!(msw_of(&env, &user) > 0);
}

#[test]
fn crashing_the_msw_price_does_not_raise_refunds() {
    let mut env = Env::new();
    let token = env.listed_token();
    let (msw, user) = (env.msw, env.trader(10 * SOL));
    env.give_msw(&user.pubkey(), 10_000_000 * MSW_UNIT);
    let honest = env.pool(&msw);
    let dump = env.swap_ix(&user, &msw, false, 10_000_000 * MSW_UNIT);
    let swap = env.swap_ix(&user, &token, true, 10 * SOL);
    env.send(&[dump], &user).unwrap();
    let before = msw_of(&env, &user);
    env.send(&[swap], &user).unwrap();
    let manipulated = env.pool(&msw);
    assert!(in_msw(&manipulated, SOL) > 3 * in_msw(&honest, SOL));
    assert_refund(msw_of(&env, &user) - before, 30 * MSW_UNIT);
}

/// Buying and selling back must not be profitable now that only the fee comes back.
#[test]
fn round_trips_do_not_pay() {
    let mut env = Env::new();
    let token = env.listed_token();
    let (msw, user) = (env.msw, env.trader(SOL));
    env.buy(&user, &token, SOL).unwrap();
    let bought = env.balance(&user.pubkey(), &token);
    env.sell(&user, &token, bought).unwrap();
    let reference = env.pool(&msw);
    let refund = msw_of(&env, &user) as u128 * reference.reserve_sol as u128
        / reference.reserve_token as u128;
    let after = env.balance(&user.pubkey(), &WSOL_MINT) + refund as u64;
    println!(
        "round trip with 1 SOL: {:+} lamports",
        after as i64 - SOL as i64
    );
    assert!(after < SOL);
}
