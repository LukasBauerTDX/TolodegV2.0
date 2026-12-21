mod common;

use anchor_lang::{
    prelude::*, solana_program::instruction::Instruction, InstructionData, ToAccountMetas,
};
use common::*;
use moonswap::constants::*;
use solana_keypair::Keypair;
use solana_signer::Signer as _;

/// Env plus a TOKEN/WSOL pool holding 1000 SOL and 100 000 TOKEN (6 decimals).
fn with_token_pool() -> (Env, Pubkey, Pubkey, Keypair) {
    let mut env = Env::new();
    let token = env.create_mint(6);
    let lp = env.trader(0);
    env.create_pool(&token, &WSOL_MINT).unwrap();
    env.add_liquidity(&lp, &token, 100_000_000_000, &WSOL_MINT, 1_000 * SOL)
        .unwrap();
    let pool = pool_pda(&token, &WSOL_MINT);
    (env, token, pool, lp)
}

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
    let (mut env, token, pool, lp) = with_token_pool();
    let state = env.pool(&pool);
    let lp_balance = env.balance(&lp.pubkey(), &state.lp_mint);
    // sqrt(1e12 * 1e11) - 1000
    assert_eq!(lp_balance, 316_227_766_016 - 1_000);

    let user = env.trader(10 * SOL);
    env.swap(&user, &WSOL_MINT, &token, 10 * SOL).unwrap();
    // 10 SOL * 0.997 * 1e11 / (1000 SOL + 9.97 SOL)
    assert_eq!(env.balance(&user.pubkey(), &token), 987_158_034);
    assert_eq!(env.balance(&user.pubkey(), &WSOL_MINT), 0);
    env.assert_solvent(&pool);

    env.swap(&user, &token, &WSOL_MINT, 987_158_034).unwrap();
    let back = env.balance(&user.pubkey(), &WSOL_MINT);
    assert!(back < 10 * SOL && back > 99 * SOL / 10, "{back}");
    env.assert_solvent(&pool);

    // The LP earned fees: withdrawing yields more SOL than deposited.
    env.remove_liquidity(&lp, &pool, lp_balance).unwrap();
    assert!(env.balance(&lp.pubkey(), &WSOL_MINT) > 1_000 * SOL);
    env.assert_solvent(&pool);

    // And the pool can be refilled from its locked remainder.
    env.add_liquidity(&lp, &token, 100_000_000_000, &WSOL_MINT, 1_000 * SOL)
        .unwrap();
    env.assert_solvent(&pool);
}

#[test]
fn exact_out_delivers_exactly() {
    let (mut env, token, pool, _) = with_token_pool();
    let user = env.trader(20 * SOL);
    let opts = env.reward_opts(&user);
    let accounts = env.swap_accounts(&user, &WSOL_MINT, &token, opts);
    let ix = |max_amount_in| Instruction {
        program_id: moonswap::ID,
        accounts: accounts.to_account_metas(None),
        data: moonswap::instruction::SwapExactOut {
            amount_out: 1_000_000_000,
            max_amount_in,
        }
        .data(),
    };
    assert_err(env.send(&[ix(10 * SOL)], &user), "SlippageExceeded");
    env.send(&[ix(11 * SOL)], &user).unwrap();
    assert_eq!(env.balance(&user.pubkey(), &token), 1_000_000_000);
    env.assert_solvent(&pool);
}

#[test]
fn slippage_limit_reverts() {
    let (mut env, token, _, _) = with_token_pool();
    let user = env.trader(10 * SOL);
    let opts = env.reward_opts(&user);
    let mut ix = env.swap_ix(&user, &WSOL_MINT, &token, 10 * SOL, opts);
    ix.data = moonswap::instruction::SwapExactIn {
        amount_in: 10 * SOL,
        min_amount_out: 987_158_035,
    }
    .data();
    assert_err(env.send(&[ix], &user), "SlippageExceeded");
}

#[test]
fn protocol_fees_only_reach_the_treasury() {
    let (mut env, token, pool, _) = with_token_pool();
    let user = env.trader(10 * SOL);
    env.swap(&user, &WSOL_MINT, &token, 10 * SOL).unwrap();
    assert!(env.collect_fees(&pool, &user.pubkey()).is_err());
    let treasury = env.treasury.pubkey();
    env.collect_fees(&pool, &treasury).unwrap();
    // 0.05 % of 10 SOL
    assert_eq!(env.balance(&treasury, &WSOL_MINT), 5_000_000);
    env.assert_solvent(&pool);
}

#[test]
fn foreign_accounts_are_rejected() {
    let (mut env, token, pool, _) = with_token_pool();
    let other = env.create_mint(6);
    env.create_pool(&other, &WSOL_MINT).unwrap();
    let other_pool = pool_pda(&other, &WSOL_MINT);
    let user = env.trader(10 * SOL);
    let opts = env.reward_opts(&user);
    let good = env.swap_accounts(&user, &WSOL_MINT, &token, opts);
    let data = moonswap::instruction::SwapExactIn {
        amount_in: SOL,
        min_amount_out: 0,
    }
    .data();
    let attempt = |env: &mut Env, accounts: moonswap::accounts::Swap| {
        let ix = Instruction {
            program_id: moonswap::ID,
            accounts: accounts.to_account_metas(None),
            data: data.clone(),
        };
        env.send(&[ix], &user)
    };

    let mut bad = clone(&good);
    bad.vault_out = vault_pda(&other_pool, &WSOL_MINT);
    assert_err(attempt(&mut env, bad), "InvalidVault");

    let mut bad = clone(&good);
    bad.vault_in = good.user_in; // pay yourself
    assert_err(attempt(&mut env, bad), "InvalidVault");

    let mut bad = clone(&good);
    bad.mint_out = other;
    assert_err(attempt(&mut env, bad), "InvalidMint");

    // Spending somebody else's tokens fails in the token program.
    let victim = env.trader(10 * SOL);
    let mut bad = clone(&good);
    bad.user_in = env.ata(&victim.pubkey(), &WSOL_MINT);
    assert!(attempt(&mut env, bad).is_err());

    attempt(&mut env, good).unwrap();
    env.assert_solvent(&pool);
}

fn clone(a: &moonswap::accounts::Swap) -> moonswap::accounts::Swap {
    let r = &a.rewards;
    moonswap::accounts::Swap {
        rewards: moonswap::accounts::RewardAccounts {
            reference_pool: r.reference_pool,
            volume_pool: r.volume_pool,
            msw_mint: r.msw_mint,
            reward_vault: r.reward_vault,
            user_msw: r.user_msw,
            instructions: r.instructions,
        },
        ..*a
    }
}

#[test]
fn unsafe_or_misordered_mints_are_rejected() {
    let mut env = Env::new();
    let fee_mint = env.create_transfer_fee_mint();
    assert_err(
        env.create_pool(&fee_mint, &WSOL_MINT),
        "UnsupportedMintExtension",
    );
    let token = env.create_mint(6);
    let (a, b) = if token < WSOL_MINT {
        (WSOL_MINT, token)
    } else {
        (token, WSOL_MINT)
    };
    assert_err(env.create_pool_raw(&a, &b), "InvalidMintOrder");
}

#[test]
fn donations_do_not_move_the_price() {
    let (mut env, _, pool, _) = with_token_pool();
    let before = env.pool(&pool);
    let vault = vault_pda(&pool, &WSOL_MINT);
    let admin = env.admin.insecure_clone();
    env.wrap_sol(&admin.pubkey(), 500 * SOL);
    let from = env.ata(&admin.pubkey(), &WSOL_MINT);
    let ix = anchor_spl::token::spl_token::instruction::transfer(
        &anchor_spl::token::spl_token::ID,
        &from,
        &vault,
        &admin.pubkey(),
        &[],
        500 * SOL,
    )
    .unwrap();
    env.send(&[ix], &admin).unwrap();
    let after = env.pool(&pool);
    assert_eq!(
        (before.reserve_a, before.reserve_b),
        (after.reserve_a, after.reserve_b)
    );
}

#[test]
fn admin_rights_are_enforced_and_transferable() {
    let (mut env, _, pool, _) = with_token_pool();
    let mallory = env.trader(0);
    let params = env.config().params;
    assert_err(env.update_config(&mallory, params), "Unauthorized");
    for data in [
        moonswap::instruction::SetPoolRewards { enabled: true }.data(),
        moonswap::instruction::SetReferencePool {}.data(),
    ] {
        assert_err(env.admin_pool(&mallory, &pool, data), "Unauthorized");
    }

    let admin = env.admin.insecure_clone();
    let mut greedy = params;
    greedy.protocol_fee_bps = 476; // 25 + 476 > 500
    assert_err(env.update_config(&admin, greedy), "InvalidConfig");
    // A pool without MSW can never become the price source.
    assert_err(env.set_reference_pool(&pool), "InvalidReferencePool");

    let next = env.trader(0);
    let propose = Instruction {
        program_id: moonswap::ID,
        accounts: env.admin_only(&admin),
        data: moonswap::instruction::ProposeAdmin {
            new_admin: Some(next.pubkey()),
        }
        .data(),
    };
    env.send(&[propose], &admin).unwrap();
    let accept = |who: &Keypair| Instruction {
        program_id: moonswap::ID,
        accounts: moonswap::accounts::AcceptAdmin {
            new_admin: who.pubkey(),
            config: config_pda(),
        }
        .to_account_metas(None),
        data: moonswap::instruction::AcceptAdmin {}.data(),
    };
    assert_err(env.send(&[accept(&mallory)], &mallory), "Unauthorized");
    env.send(&[accept(&next)], &next).unwrap();
    assert_err(env.update_config(&admin, params), "Unauthorized");
    env.update_config(&next, params).unwrap();
}

/// Random operations from several users; after each one the vaults must match the
/// books exactly and one LP share must never lose value.
#[test]
fn random_operations_keep_the_pool_solvent() {
    let (mut env, token, pool, lp) = with_token_pool();
    env.enable_rewards(&pool, true).unwrap();
    let user = env.trader(5_000 * SOL);
    env.mint_to(&token, &user.pubkey(), 500_000_000_000);
    let lp_mint = env.pool(&pool).lp_mint;
    let mut seed = 0x2545_F491_4F6C_DD1Du64;
    let mut next = |max: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed % max + 1
    };
    let share_value = |env: &Env| {
        let p = env.pool(&pool);
        let k = p.reserve_a as f64 * p.reserve_b as f64;
        k.sqrt() / (env.mint(&lp_mint).supply + MINIMUM_LIQUIDITY) as f64
    };
    let mut value = share_value(&env);
    let mut succeeded = 0;
    for _ in 0..200 {
        let result = match next(4) {
            1 => {
                let amount = next(50 * SOL);
                env.swap(&user, &WSOL_MINT, &token, amount)
            }
            2 => {
                let amount = next(5_000_000_000);
                env.swap(&user, &token, &WSOL_MINT, amount)
            }
            3 => {
                let (t, s) = (next(1_000_000_000), next(10 * SOL));
                env.add_liquidity(&lp, &token, t, &WSOL_MINT, s)
            }
            _ => {
                let held = env.balance(&lp.pubkey(), &lp_mint);
                let amount = next(held / 10);
                env.remove_liquidity(&lp, &pool, amount)
            }
        };
        succeeded += result.is_ok() as u32;
        env.advance(next(120) as i64);
        env.assert_solvent(&pool);
        let now = share_value(&env);
        assert!(now >= value * (1.0 - 1e-12), "{now} < {value}");
        value = now;
    }
    assert!(succeeded > 150, "only {succeeded} operations succeeded");
}
