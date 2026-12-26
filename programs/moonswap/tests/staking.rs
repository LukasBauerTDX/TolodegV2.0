mod common;

use anchor_lang::prelude::*;
use common::*;
use moonswap::constants::*;
use solana_keypair::Keypair;
use solana_signer::Signer as _;

const DAY: i64 = SECONDS_PER_DAY;

/// Pool with `lamports` of trading fees for stakers waiting to be collected.
fn earn(env: &mut Env, token: &Pubkey, lamports: u64) {
    // 0.05 % protocol fee, half of it for stakers
    env.whale_buys(token, lamports * 4_000);
}
fn collect(env: &mut Env, token: &Pubkey) {
    let treasury = env.treasury.pubkey();
    env.collect_fees(token, &treasury, u64::MAX).unwrap();
}
fn staker(env: &mut Env, msw: u64) -> Keypair {
    let user = env.trader(0);
    env.give_msw(&user.pubkey(), msw * MSW_UNIT);
    env.stake(&user, msw * MSW_UNIT).unwrap();
    user
}
/// Claims and returns all SOL rewards received so far.
fn claimed(env: &mut Env, user: &Keypair) -> u64 {
    env.unstake(user, &user.pubkey(), 0).unwrap();
    env.balance(&user.pubkey(), &WSOL_MINT)
}
#[track_caller]
fn assert_near(actual: u64, expected: u64) {
    assert!(
        actual <= expected && expected - actual <= expected / 1_000 + 2,
        "{actual} instead of {expected}"
    );
}

#[test]
fn rewards_are_split_by_stake_and_time() {
    let mut env = Env::new();
    let token = env.listed_token();
    let a = staker(&mut env, 100);
    let b = staker(&mut env, 300);
    earn(&mut env, &token, SOL / 100);
    collect(&mut env, &token);
    assert_eq!(claimed(&mut env, &a), 0, "nothing is paid at once");

    env.advance(7 * DAY / 2);
    assert_near(claimed(&mut env, &a), SOL / 100 / 8);
    // Someone who joins late only shares what is released afterwards.
    let c = staker(&mut env, 400);
    env.advance(30 * DAY);
    assert_near(claimed(&mut env, &a), SOL / 100 * 3 / 16);
    assert_near(claimed(&mut env, &b), SOL / 100 * 9 / 16);
    assert_near(claimed(&mut env, &c), SOL / 100 / 4);
    let rest = env.token(&pda(&[STAKE_REWARDS_SEED])).amount;
    assert!(rest < 10, "{rest} lamports are stuck");
}

#[test]
fn stake_can_always_be_taken_back() {
    let mut env = Env::new();
    let user = staker(&mut env, 100);
    let (key, msw) = (user.pubkey(), env.msw);
    let thief = staker(&mut env, 1);
    assert_err(env.unstake(&thief, &key, MSW_UNIT), "ConstraintHasOne");
    assert_err(
        env.unstake(&thief, &thief.pubkey(), 2 * MSW_UNIT),
        "InsufficientLiquidity",
    );
    env.unstake(&user, &key, 40 * MSW_UNIT).unwrap();
    env.unstake(&user, &key, 60 * MSW_UNIT).unwrap();
    assert_eq!(env.balance(&key, &msw), 100 * MSW_UNIT);
    // And staked again with the same account.
    env.stake(&user, 100 * MSW_UNIT).unwrap();
    assert_err(env.stake(&user, 0), "ZeroAmount");
}

#[test]
fn staking_around_a_payout_earns_nothing() {
    let mut env = Env::new();
    let token = env.listed_token();
    let honest = staker(&mut env, 100);
    earn(&mut env, &token, SOL / 100);
    let sniper = staker(&mut env, 1_000_000);
    collect(&mut env, &token);
    env.advance(1);
    let gained = claimed(&mut env, &sniper);
    assert!(gained < 20, "{gained}");
    env.unstake(&sniper, &sniper.pubkey(), 1_000_000 * MSW_UNIT)
        .unwrap();
    env.advance(8 * DAY);
    assert_near(claimed(&mut env, &honest), SOL / 100);
}

#[test]
fn rewards_wait_for_the_first_staker() {
    let mut env = Env::new();
    let token = env.listed_token();
    earn(&mut env, &token, SOL / 100);
    collect(&mut env, &token);
    env.advance(20 * DAY);
    let user = staker(&mut env, 1);
    env.advance(7 * DAY);
    assert_near(claimed(&mut env, &user), SOL / 100);
}

#[test]
fn dust_payouts_cannot_delay_rewards() {
    let mut env = Env::new();
    let token = env.listed_token();
    let user = staker(&mut env, 100);
    earn(&mut env, &token, SOL / 100);
    collect(&mut env, &token);
    for _ in 0..14 {
        env.advance(DAY / 2);
        env.whale_buys(&token, 1_000_000);
        collect(&mut env, &token);
    }
    env.advance(60);
    assert!(claimed(&mut env, &user) > SOL / 100 * 999 / 1_000);
}
