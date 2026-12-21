mod common;

use anchor_lang::prelude::*;
use common::*;
use moonswap::{constants::*, state::Pool};
use solana_keypair::Keypair;
use solana_signer::Signer as _;

/// What `lamports` are worth in MSW according to the untouched reference pool.
fn in_msw(reference: &Pool, lamports: u64) -> u64 {
    let (sol, msw) = reference.reserves_from(&WSOL_MINT).unwrap();
    (lamports as u128 * msw as u128 / sol as u128) as u64
}

/// TWAP rounding may cost a few base units, never add any.
#[track_caller]
fn assert_reward(actual: u64, expected: u64) {
    assert!(
        actual <= expected && expected - actual <= 5,
        "reward {actual}, expected {expected}"
    );
}

struct Setup {
    env: Env,
    token: Pubkey,
    pool: Pubkey,
    reference: Pubkey,
}

/// TOKEN/WSOL pool (0.01 SOL per TOKEN) with rewards on and a warm oracle.
fn setup() -> Setup {
    let mut env = Env::new();
    let token = env.create_mint(6);
    let admin = env.admin.insecure_clone();
    env.create_pool(&token, &WSOL_MINT).unwrap();
    env.add_liquidity(&admin, &token, 100_000_000_000, &WSOL_MINT, 1_000 * SOL)
        .unwrap();
    let pool = pool_pda(&token, &WSOL_MINT);
    env.enable_rewards(&pool, true).unwrap();
    env.advance(WINDOW);
    let reference = pool_pda(&env.msw, &WSOL_MINT);
    Setup {
        env,
        token,
        pool,
        reference,
    }
}

fn msw_of(env: &Env, user: &Keypair) -> u64 {
    env.balance(&user.pubkey(), &env.msw)
}

#[test]
fn pays_one_percent_plus_network_fee() {
    let Setup {
        mut env,
        token,
        reference,
        ..
    } = setup();
    let user = env.trader(10 * SOL);
    let reference = env.pool(&reference);
    let opts = env.reward_opts(&user);
    let swap = env.swap_ix(&user, &WSOL_MINT, &token, 10 * SOL, opts);
    let [limit, price] = priority_fee(200_000, 50_000); // = 10 000 lamports
    let meta = env.send(&[limit, price, swap], &user).unwrap();
    println!("swap: {} CU", meta.compute_units_consumed);

    // The refund equals what the network really charged.
    assert_eq!(meta.fee, 15_000);
    // 1 % of 10 SOL = 0.1 SOL = 100 MSW, plus 15 000 lamports = 0.015 MSW
    let expected = in_msw(&reference, SOL / 10 + 15_000);
    assert_eq!(expected, 100_015_000_000);
    assert_reward(msw_of(&env, &user), expected);
    assert_eq!(env.config().rewards_total, msw_of(&env, &user));
}

#[test]
fn selling_for_sol_uses_the_sol_received() {
    let Setup {
        mut env,
        token,
        reference,
        ..
    } = setup();
    let user = env.trader(0);
    env.mint_to(&token, &user.pubkey(), 1_000_000_000);
    let reference = env.pool(&reference);
    env.swap(&user, &token, &WSOL_MINT, 1_000_000_000).unwrap();
    let received = env.balance(&user.pubkey(), &WSOL_MINT);
    assert_reward(
        msw_of(&env, &user),
        in_msw(&reference, received / 100 + BASE_FEE_LAMPORTS),
    );
}

/// The traded pool and the price source are the same account here.
#[test]
fn trading_msw_itself_is_rewarded_at_the_old_price() {
    let Setup {
        mut env, reference, ..
    } = setup();
    let msw = env.msw;
    let user = env.trader(100 * SOL);
    let before = env.pool(&reference);
    env.swap(&user, &WSOL_MINT, &msw, 100 * SOL).unwrap();
    let after = env.pool(&reference);
    env.assert_solvent(&reference);
    let (_, msw_before) = before.reserves_from(&WSOL_MINT).unwrap();
    let (_, msw_after) = after.reserves_from(&WSOL_MINT).unwrap();
    let bought = msw_before - msw_after;
    assert_reward(
        msw_of(&env, &user) - bought,
        in_msw(&before, SOL + BASE_FEE_LAMPORTS),
    );
}

#[test]
fn msw_token_pair_is_valued_in_msw() {
    let Setup {
        mut env,
        token,
        reference,
        ..
    } = setup();
    let (msw, admin) = (env.msw, env.admin.insecure_clone());
    env.create_pool(&msw, &token).unwrap();
    env.add_liquidity(&admin, &msw, 1_000_000 * MSW_UNIT, &token, 100_000_000_000)
        .unwrap();
    env.enable_rewards(&pool_pda(&msw, &token), true).unwrap();
    let user = env.trader(0);
    env.give_msw(&user.pubkey(), 1_000 * MSW_UNIT);
    let reference = env.pool(&reference);
    env.swap(&user, &msw, &token, 1_000 * MSW_UNIT).unwrap();
    assert_reward(
        msw_of(&env, &user),
        10 * MSW_UNIT + in_msw(&reference, BASE_FEE_LAMPORTS),
    );
}

#[test]
fn token_token_pair_needs_a_vetted_volume_pool() {
    let Setup {
        mut env,
        token,
        pool,
        reference,
    } = setup();
    let admin = env.admin.insecure_clone();
    let other = env.create_mint(6);
    env.create_pool(&token, &other).unwrap();
    env.add_liquidity(&admin, &token, 50_000_000_000, &other, 50_000_000_000)
        .unwrap();
    env.enable_rewards(&pool_pda(&token, &other), true).unwrap();
    let user = env.trader(0);
    env.mint_to(&token, &user.pubkey(), 3_000_000_000);
    let mut opts = env.reward_opts(&user);

    // Without a price for TOKEN the swap works but is not rewarded.
    let ix = env.swap_ix(&user, &token, &other, 1_000_000_000, opts);
    env.send(&[ix], &user).unwrap();
    assert_eq!(msw_of(&env, &user), 0);

    // An unvetted pool with an absurd price is ignored.
    let fake = pool_pda(&other, &WSOL_MINT);
    env.create_pool(&other, &WSOL_MINT).unwrap();
    env.add_liquidity(&admin, &other, 10_000, &WSOL_MINT, 10_000 * SOL)
        .unwrap();
    env.advance(WINDOW);
    opts.volume_pool = Some(fake);
    let ix = env.swap_ix(&user, &token, &other, 1_000_000_000, opts);
    env.send(&[ix], &user).unwrap();
    assert_eq!(msw_of(&env, &user), 0);

    // 1000 TOKEN = 10 SOL according to the vetted TOKEN/WSOL pool.
    opts.volume_pool = Some(pool);
    let reference = env.pool(&reference);
    let ix = env.swap_ix(&user, &token, &other, 1_000_000_000, opts);
    env.send(&[ix], &user).unwrap();
    assert_reward(
        msw_of(&env, &user),
        in_msw(&reference, SOL / 10 + BASE_FEE_LAMPORTS),
    );
}

#[test]
fn two_hop_order_is_rewarded_once() {
    let Setup {
        mut env,
        token,
        pool,
        reference,
    } = setup();
    let admin = env.admin.insecure_clone();
    let other = env.create_mint(6);
    let second = pool_pda(&other, &WSOL_MINT);
    env.create_pool(&other, &WSOL_MINT).unwrap();
    env.add_liquidity(&admin, &other, 100_000_000_000, &WSOL_MINT, 1_000 * SOL)
        .unwrap();
    let user = env.trader(0);
    env.mint_to(&token, &user.pubkey(), 2_000_000_000);
    let opts = env.reward_opts(&user);
    let route = [&token, &WSOL_MINT, &other];

    let ix = env.two_hop_ix(&user, route, 1_000_000_000, u64::MAX, opts);
    assert_err(env.send(&[ix], &user), "SlippageExceeded");

    // Both pools must be vetted.
    let ix = env.two_hop_ix(&user, route, 1_000_000_000, 1, opts);
    env.send(&[ix], &user).unwrap();
    assert_eq!(msw_of(&env, &user), 0);
    assert!(env.balance(&user.pubkey(), &other) > 960_000_000);

    env.enable_rewards(&second, true).unwrap();
    let reference = env.pool(&reference);
    let sol_before = env.pool(&pool).reserves_from(&WSOL_MINT).unwrap().0;
    let ix = env.two_hop_ix(&user, route, 1_000_000_000, 1, opts);
    let meta = env.send(&[ix], &user).unwrap();
    println!("two-hop swap: {} CU", meta.compute_units_consumed);
    let sol_moved = sol_before - env.pool(&pool).reserves_from(&WSOL_MINT).unwrap().0;
    assert_reward(
        msw_of(&env, &user),
        in_msw(&reference, sol_moved / 100 + BASE_FEE_LAMPORTS),
    );
    env.assert_solvent(&pool);
    env.assert_solvent(&second);
}

#[test]
fn network_fee_is_refunded_once_and_capped() {
    let Setup {
        mut env,
        token,
        reference,
        ..
    } = setup();
    let user = env.trader(10 * SOL);
    let reference = env.pool(&reference);
    let opts = env.reward_opts(&user);
    let first = env.swap_ix(&user, &WSOL_MINT, &token, SOL, opts);
    let second = env.swap_ix(&user, &WSOL_MINT, &token, 2 * SOL, opts);
    env.send(&[first.clone(), second], &user).unwrap();
    assert_reward(
        msw_of(&env, &user),
        in_msw(&reference, 3 * SOL / 100 + BASE_FEE_LAMPORTS),
    );

    // A priority fee of 0.02 SOL is refunded only up to the 100 000 lamport cap.
    let before = msw_of(&env, &user);
    let [limit, price] = priority_fee(200_000, 100_000_000);
    env.send(&[limit, price, first], &user).unwrap();
    assert_reward(
        msw_of(&env, &user) - before,
        in_msw(&reference, SOL / 100 + 100_000),
    );
}

#[test]
fn unvetted_pool_or_cold_oracle_pays_nothing() {
    let Setup {
        mut env,
        token,
        pool,
        ..
    } = setup();
    env.enable_rewards(&pool, false).unwrap();
    let user = env.trader(10 * SOL);
    env.swap(&user, &WSOL_MINT, &token, SOL).unwrap();
    assert_eq!(msw_of(&env, &user), 0);

    // Fresh deployment whose reference pool has not completed a window yet.
    let mut env = Env::bare();
    env.initialize().unwrap();
    let (msw, admin) = (env.msw, env.admin.insecure_clone());
    let reference = pool_pda(&msw, &WSOL_MINT);
    env.create_pool(&msw, &WSOL_MINT).unwrap();
    env.add_liquidity(&admin, &msw, 1_000_000 * MSW_UNIT, &WSOL_MINT, 1_000 * SOL)
        .unwrap();
    env.set_reference_pool(&reference).unwrap();
    env.enable_rewards(&reference, true).unwrap();
    env.advance(WINDOW - 1);
    let user = env.trader(SOL);
    env.swap(&user, &WSOL_MINT, &msw, SOL).unwrap();
    assert_eq!(env.config().rewards_total, 0);
}

#[test]
fn daily_cap_limits_and_resets() {
    let Setup { mut env, token, .. } = setup();
    let admin = env.admin.insecure_clone();
    let mut params = env.config().params;
    params.daily_reward_cap = 15 * MSW_UNIT;
    env.update_config(&admin, params).unwrap();
    let user = env.trader(10 * SOL);
    for _ in 0..3 {
        // Each would earn about 10 MSW; the swap itself always goes through.
        env.swap(&user, &WSOL_MINT, &token, SOL).unwrap();
    }
    assert_eq!(msw_of(&env, &user), 15 * MSW_UNIT);
    env.advance(SECONDS_PER_DAY);
    env.swap(&user, &WSOL_MINT, &token, SOL).unwrap();
    let total = msw_of(&env, &user);
    assert!(total > 24 * MSW_UNIT && total < 26 * MSW_UNIT, "{total}");
}

#[test]
fn empty_reward_vault_does_not_block_trading() {
    let mut env = Env::bare();
    env.initialize().unwrap();
    let (msw, admin) = (env.msw, env.admin.insecure_clone());
    let reference = pool_pda(&msw, &WSOL_MINT);
    env.create_pool(&msw, &WSOL_MINT).unwrap();
    env.add_liquidity(&admin, &msw, 1_000_000 * MSW_UNIT, &WSOL_MINT, 1_000 * SOL)
        .unwrap();
    env.set_reference_pool(&reference).unwrap();
    env.enable_rewards(&reference, true).unwrap();
    env.advance(WINDOW);
    let user = env.trader(SOL);
    env.swap(&user, &WSOL_MINT, &msw, SOL).unwrap();
    assert_eq!(env.config().rewards_total, 0);
    assert!(msw_of(&env, &user) > 0);
}

#[test]
fn crashing_the_msw_price_does_not_raise_rewards() {
    let Setup {
        mut env,
        token,
        reference,
        ..
    } = setup();
    let msw = env.msw;
    let user = env.trader(10 * SOL);
    // Dump MSW so that one SOL suddenly buys four times as many MSW ...
    env.give_msw(&user.pubkey(), 10_000_000 * MSW_UNIT);
    let honest = env.pool(&reference);
    let opts = env.reward_opts(&user);
    let mut quiet = opts;
    quiet.user_msw = None;
    let dump = env.swap_ix(&user, &msw, &WSOL_MINT, 10_000_000 * MSW_UNIT, quiet);
    let swap = env.swap_ix(&user, &WSOL_MINT, &token, 10 * SOL, opts);
    env.send(&[dump, swap], &user).unwrap();
    let manipulated = env.pool(&reference);
    assert!(in_msw(&manipulated, SOL) > 3 * in_msw(&honest, SOL));
    // ... yet the reward is still priced with the average (and no fee refund, as
    // this is the second swap in the transaction).
    assert_reward(msw_of(&env, &user), in_msw(&honest, SOL / 10));
}

#[test]
fn reward_accounts_cannot_be_spoofed() {
    let Setup {
        mut env,
        token,
        pool,
        ..
    } = setup();
    let user = env.trader(10 * SOL);
    // Another real pool as reference: priced as "unknown", nothing is paid.
    let mut opts = env.reward_opts(&user);
    opts.reference_pool = Some(pool);
    let ix = env.swap_ix(&user, &WSOL_MINT, &token, SOL, opts);
    env.send(&[ix], &user).unwrap();
    assert_eq!(msw_of(&env, &user), 0);

    // Draining the vault into itself or into foreign accounts is rejected.
    let stranger = env.trader(0);
    let mut opts = env.reward_opts(&user);
    opts.user_msw = Some(env.ata(&stranger.pubkey(), &env.msw));
    let ix = env.swap_ix(&user, &WSOL_MINT, &token, SOL, opts);
    assert_err(env.send(&[ix], &user), "Unauthorized");
}

/// Buys and sells back 1 SOL; returns profit (+) or loss (-) in lamports with MSW
/// valued at the reference price. Documents the trade-off described in the README.
fn round_trip_profit(lp_fee_bps: u16, protocol_fee_bps: u16) -> i64 {
    let Setup {
        mut env,
        token,
        reference,
        ..
    } = setup();
    let admin = env.admin.insecure_clone();
    let mut params = env.config().params;
    params.lp_fee_bps = lp_fee_bps;
    params.protocol_fee_bps = protocol_fee_bps;
    env.update_config(&admin, params).unwrap();
    let user = env.trader(SOL);
    env.swap(&user, &WSOL_MINT, &token, SOL).unwrap();
    let bought = env.balance(&user.pubkey(), &token);
    env.swap(&user, &token, &WSOL_MINT, bought).unwrap();
    let (sol, msw) = env.pool(&reference).reserves_from(&WSOL_MINT).unwrap();
    let reward = msw_of(&env, &user) as u128 * sol as u128 / msw as u128;
    let network_fees = 2 * BASE_FEE_LAMPORTS;
    let after = env.balance(&user.pubkey(), &WSOL_MINT) + reward as u64;
    after as i64 - (SOL + network_fees) as i64
}

#[test]
fn wash_trading_pays_unless_fees_cover_the_reward() {
    let with_defaults = round_trip_profit(25, 5);
    let self_funded = round_trip_profit(25, 100);
    println!("round trip with 1 SOL: 0.30 % fee {with_defaults:+}, 1.25 % fee {self_funded:+}");
    assert!(with_defaults > 0);
    assert!(self_funded < 0);
}
