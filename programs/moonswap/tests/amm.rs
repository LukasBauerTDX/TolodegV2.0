mod common;

use anchor_lang::{prelude::*, InstructionData};
use common::*;
use moonswap::constants::*;
use solana_keypair::Keypair;
use solana_signer::Signer as _;

#[test]
fn only_upgrade_authority_initializes() {
    let mut env = Env::bare();
    let attacker = Keypair::new();
    env.fund_sol(&attacker.pubkey(), 10 * SOL);
    let msw = env.msw;
    assert_err(env.initialize_as(&attacker, &msw), "NotUpgradeAuthority");
    env.initialize().unwrap();
    assert!(env.initialize().is_err(), "second initialize must fail");
}

#[test]
fn msw_supply_must_be_fixed() {
    let mut env = Env::bare();
    let inflatable = env.create_msw(false);
    let admin = env.admin.insecure_clone();
    assert_err(env.initialize_as(&admin, &inflatable), "MintNotFixedSupply");
}

#[test]
fn pool_lifecycle() {
    let mut env = Env::new();
    let token = env.create_mint(6);
    let lp = env.trader(0);
    env.create_pool(&token).unwrap();
    env.add_liquidity(&lp, &token, 100_000 * UNIT, 1_000 * SOL)
        .unwrap();
    let lp_mint = env.pool(&token).lp_mint;
    let shares = env.balance(&lp.pubkey(), &lp_mint);
    // sqrt(1e12 * 1e11) - 1000
    assert_eq!(shares, 316_227_766_016 - 1_000);

    let user = env.trader(10 * SOL);
    env.buy(&user, &token, 10 * SOL).unwrap();
    // 10 SOL * 0.997 * 1e11 / (1000 SOL + 9.97 SOL)
    assert_eq!(env.balance(&user.pubkey(), &token), 987_158_034);
    assert_eq!(env.balance(&user.pubkey(), &WSOL_MINT), 0);
    env.assert_solvent(&token);

    env.sell(&user, &token, 987_158_034).unwrap();
    let back = env.balance(&user.pubkey(), &WSOL_MINT);
    assert!(back < 10 * SOL && back > 99 * SOL / 10, "{back}");
    env.assert_solvent(&token);

    // The LP earned fees: withdrawing yields more SOL than deposited.
    env.remove_liquidity(&lp, &token, shares).unwrap();
    assert!(env.balance(&lp.pubkey(), &WSOL_MINT) > 1_000 * SOL);
    env.assert_solvent(&token);

    // And the pool can be refilled from its locked remainder.
    env.add_liquidity(&lp, &token, 100_000 * UNIT, 1_000 * SOL)
        .unwrap();
    env.assert_solvent(&token);
}

/// Buyer and seller both pay their fee in SOL, and the treasury only ever collects SOL.
#[test]
fn fees_are_always_paid_in_sol() {
    let mut env = Env::new();
    let token = env.listed_token();
    let user = env.trader(10 * SOL);
    env.mint_to(&token, &user.pubkey(), 1_000 * UNIT);
    env.buy(&user, &token, 10 * SOL).unwrap();
    // 0.05 % of 10 SOL
    assert_eq!(env.pool(&token).protocol_fees, 5_000_000);
    env.sell(&user, &token, 1_000 * UNIT).unwrap();
    let fees = env.pool(&token).protocol_fees;
    assert!(fees > 9_900_000 && fees < 10_200_000, "{fees}");

    assert!(env.collect_fees(&token, &user.pubkey(), fees).is_err());
    env.fund_treasury();
    let treasury = env.treasury.pubkey();
    let before = env.svm.get_balance(&treasury).unwrap();
    // The payer advances the amount, so it can be collected in parts.
    env.collect_fees(&token, &treasury, 4_000_000).unwrap();
    assert_eq!(env.pool(&token).protocol_fees, fees - 4_000_000);
    env.collect_fees(&token, &treasury, u64::MAX).unwrap();
    assert_err(env.collect_fees(&token, &treasury, 1), "ZeroAmount");
    // The other half goes to the stakers.
    let received = env.svm.get_balance(&treasury).unwrap() - before;
    assert_eq!(received, fees - fees / 2);
    assert_eq!(env.token(&pda(&[STAKE_REWARDS_SEED])).amount, fees / 2);
    env.assert_solvent(&token);
}

#[test]
fn exact_out_and_slippage_limits() {
    let mut env = Env::new();
    let token = env.listed_token();
    let user = env.trader(20 * SOL);
    let order = |env: &mut Env, is_buy, amount_out, max_amount_in| {
        let accounts = env.swap_accounts(&user, &token);
        let data = moonswap::instruction::SwapExactOut {
            is_buy,
            amount_out,
            max_amount_in,
        };
        env.send(&[ix(accounts, data)], &user)
    };
    let too_cheap = order(&mut env, true, 1_000 * UNIT, 10 * SOL);
    assert_err(too_cheap, "SlippageExceeded");
    order(&mut env, true, 1_000 * UNIT, 11 * SOL).unwrap();
    assert_eq!(env.balance(&user.pubkey(), &token), 1_000 * UNIT);
    let before = env.balance(&user.pubkey(), &WSOL_MINT);
    order(&mut env, false, 5 * SOL, 1_000 * UNIT).unwrap();
    assert_eq!(env.balance(&user.pubkey(), &WSOL_MINT), before + 5 * SOL);
    env.assert_solvent(&token);

    let accounts = env.swap_accounts(&user, &token);
    let data = moonswap::instruction::SwapExactIn {
        is_buy: true,
        amount_in: SOL,
        min_amount_out: 101 * UNIT,
    };
    assert_err(env.send(&[ix(accounts, data)], &user), "SlippageExceeded");
}

#[test]
fn foreign_accounts_are_rejected() {
    let mut env = Env::new();
    let (token, other) = (env.listed_token(), env.listed_token());
    let user = env.trader(10 * SOL);
    let victim = env.trader(10 * SOL);
    let attempt = |env: &mut Env, change: &dyn Fn(&Env, &mut moonswap::accounts::Swap)| {
        let mut accounts = env.swap_accounts(&user, &token);
        change(env, &mut accounts);
        let data = moonswap::instruction::SwapExactIn {
            is_buy: true,
            amount_in: SOL,
            min_amount_out: 0,
        };
        env.send(&[ix(accounts, data)], &user)
    };
    // A richer vault, paying yourself, a different token, a stranger's wallet or rewards.
    let other_pool = pool_pda(&other);
    let result = attempt(&mut env, &|_, a| {
        a.market.vault_token = vault_pda(&other_pool, &other)
    });
    assert_err(result, "ConstraintHasOne");
    let result = attempt(&mut env, &|_, a| a.market.vault_sol = a.user_sol);
    assert_err(result, "Constraint");
    let result = attempt(&mut env, &|_, a| a.market.token_mint = other);
    assert_err(result, "ConstraintHasOne");
    let result = attempt(&mut env, &|env, a| {
        a.user_sol = env.ata(&victim.pubkey(), &WSOL_MINT)
    });
    assert!(result.is_err());
    let result = attempt(&mut env, &|env, a| {
        a.refunds.trader_msw = Some(env.ata(&victim.pubkey(), &env.msw))
    });
    assert_err(result, "Unauthorized");
    attempt(&mut env, &|_, _| {}).unwrap();
    env.assert_solvent(&token);
}

#[test]
fn unsupported_mints_are_rejected() {
    let mut env = Env::new();
    let fee_mint = env.create_transfer_fee_mint();
    assert_err(env.create_pool(&fee_mint), "UnsupportedMintExtension");
    assert!(env.create_pool(&WSOL_MINT).is_err());
}

#[test]
fn donations_do_not_move_the_price() {
    let mut env = Env::new();
    let token = env.listed_token();
    let price = env.pool(&token).spot_price();
    env.donate(&token, &vault_pda(&pool_pda(&token), &token), 50_000 * UNIT);
    let user = env.trader(SOL);
    env.buy(&user, &token, 1_000).unwrap();
    assert!(env.pool(&token).spot_price() - price < price / 1_000_000);
}

#[test]
fn admin_rights_are_enforced_and_transferable() {
    let mut env = Env::new();
    let token = env.listed_token();
    let mallory = env.trader(0);
    let params = env.config().params;
    assert_err(env.update_config(&mallory, params), "Unauthorized");
    for data in [
        moonswap::instruction::SetPoolFeatures { refunds: true }.data(),
        moonswap::instruction::SetReferencePool {}.data(),
    ] {
        assert_err(
            env.admin_pool(&mallory, &pool_pda(&token), data),
            "Unauthorized",
        );
    }

    let admin = env.admin.insecure_clone();
    let invalid: [fn(&mut moonswap::state::ConfigParams); 5] = [
        |p| p.protocol_fee_bps = 476, // 25 + 476 > 500
        |p| p.refund_bps = 10_001,    // more than the fee
        |p| p.limit_fee_bps = 501,
        |p| p.staker_share_bps = 10_001,
        |p| p.price_window_secs = 59,
    ];
    for change in invalid {
        let mut bad = params;
        change(&mut bad);
        assert_err(env.update_config(&admin, bad), "InvalidConfig");
    }
    // Only the MSW pool can become the price source.
    assert_err(env.set_reference_pool(&token), "InvalidReferencePool");

    let next = env.trader(0);
    let propose = ix(
        env.admin_only(&admin),
        moonswap::instruction::ProposeAdmin {
            new_admin: Some(next.pubkey()),
        },
    );
    env.send(&[propose], &admin).unwrap();
    let accept = |who: &Keypair| {
        let accounts = moonswap::accounts::AcceptAdmin {
            new_admin: who.pubkey(),
            config: config_pda(),
        };
        ix(accounts, moonswap::instruction::AcceptAdmin {})
    };
    assert_err(env.send(&[accept(&mallory)], &mallory), "Unauthorized");
    env.send(&[accept(&next)], &next).unwrap();
    assert_err(env.update_config(&admin, params), "Unauthorized");
    env.update_config(&next, params).unwrap();
}
