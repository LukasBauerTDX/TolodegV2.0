//! Test harness: runs the compiled program (`target/deploy/moonswap.so`) in LiteSVM.
#![allow(dead_code)]

use anchor_lang::{
    prelude::*,
    solana_program::{instruction::Instruction, system_instruction},
    AccountDeserialize, InstructionData, ToAccountMetas,
};
use anchor_spl::{
    associated_token::{
        get_associated_token_address_with_program_id as ata_address,
        spl_associated_token_account::instruction::create_associated_token_account_idempotent,
    },
    token::spl_token,
    token_2022::spl_token_2022::{
        self,
        extension::{metadata_pointer, transfer_fee, ExtensionType},
        instruction as token_ix,
    },
    token_interface::{Mint, TokenAccount},
};
use litesvm::{types::TransactionMetadata, LiteSVM};
use moonswap::{constants::*, state::*};
use solana_clock::Clock;
use solana_keypair::Keypair;
use solana_message::Message;
use solana_signer::Signer as _;
use solana_transaction::Transaction;

pub const SOL: u64 = 1_000_000_000;
pub const MSW_UNIT: u64 = 1_000_000_000;
pub const WINDOW: i64 = 600;
pub const START: i64 = 1_800_000_000;

pub type TxResult = std::result::Result<TransactionMetadata, String>;

pub struct Env {
    pub svm: LiteSVM,
    pub admin: Keypair,
    pub treasury: Keypair,
    pub msw: Pubkey,
}

pub fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &moonswap::ID).0
}
pub fn config_pda() -> Pubkey {
    pda(&[CONFIG_SEED])
}
pub fn reward_vault() -> Pubkey {
    pda(&[REWARD_VAULT_SEED])
}
pub fn pool_pda(x: &Pubkey, y: &Pubkey) -> Pubkey {
    let (a, b) = if x < y { (x, y) } else { (y, x) };
    pda(&[POOL_SEED, a.as_ref(), b.as_ref()])
}
pub fn vault_pda(pool: &Pubkey, mint: &Pubkey) -> Pubkey {
    pda(&[VAULT_SEED, pool.as_ref(), mint.as_ref()])
}
pub fn lp_pda(pool: &Pubkey) -> Pubkey {
    pda(&[LP_MINT_SEED, pool.as_ref()])
}

pub fn default_params(treasury: Pubkey) -> ConfigParams {
    ConfigParams {
        treasury,
        lp_fee_bps: 25,
        protocol_fee_bps: 5,
        reward_bps: 100,
        daily_reward_cap: 1_000_000 * MSW_UNIT,
        max_tx_cost_lamports: 100_000,
        twap_window_secs: WINDOW,
    }
}

/// Overrides for the optional reward accounts of a swap.
#[derive(Clone, Copy)]
pub struct RewardOpts {
    pub reference_pool: Option<Pubkey>,
    pub volume_pool: Option<Pubkey>,
    pub user_msw: Option<Pubkey>,
}

impl Env {
    /// Program deployed, MSW minted with a fixed supply, not initialized yet.
    pub fn bare() -> Self {
        let mut svm = LiteSVM::new();
        let so = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../target/deploy/moonswap.so"
        );
        svm.add_program_from_file(moonswap::ID, so)
            .expect("run `npm run build:program` first");
        let admin = Keypair::new();
        // LiteSVM deploys without upgrade authority; write one into ProgramData.
        let loader = anchor_lang::solana_program::bpf_loader_upgradeable::ID;
        let data_key = Pubkey::find_program_address(&[moonswap::ID.as_ref()], &loader).0;
        let mut data = svm.get_account(&data_key).unwrap();
        data.data[12] = 1;
        data.data[13..45].copy_from_slice(admin.pubkey().as_ref());
        svm.set_account(data_key, data).unwrap();

        // WSOL mint, which LiteSVM may not provide.
        if svm.get_account(&WSOL_MINT).is_none() {
            use anchor_lang::solana_program::program_pack::Pack;
            let mut data = vec![0; spl_token::state::Mint::LEN];
            spl_token::state::Mint {
                decimals: 9,
                is_initialized: true,
                ..Default::default()
            }
            .pack_into_slice(&mut data);
            svm.set_account(
                WSOL_MINT,
                solana_account::Account {
                    lamports: SOL,
                    data,
                    owner: spl_token::ID,
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .unwrap();
        }

        let mut env = Env {
            svm,
            treasury: Keypair::new(),
            msw: Pubkey::default(),
            admin,
        };
        env.set_time(START);
        env.fund_sol(&env.admin.pubkey(), 1_000_000 * SOL);
        env.msw = env.create_msw(true);
        env
    }

    /// Initialized, reward vault filled, MSW/WSOL pool (1 SOL = 1000 MSW) approved
    /// and its price oracle warmed up.
    pub fn new() -> Self {
        let mut env = Self::bare();
        env.initialize().unwrap();
        let admin = env.admin.insecure_clone();
        let (from, to) = (env.ata(&admin.pubkey(), &env.msw), reward_vault());
        env.send(
            &[token_ix::transfer_checked(
                &spl_token_2022::ID,
                &from,
                &env.msw,
                &to,
                &admin.pubkey(),
                &[],
                100_000_000 * MSW_UNIT,
                9,
            )
            .unwrap()],
            &admin,
        )
        .unwrap();
        let msw = env.msw;
        env.create_pool(&msw, &WSOL_MINT).unwrap();
        env.add_liquidity(
            &admin,
            &msw,
            10_000_000 * MSW_UNIT,
            &WSOL_MINT,
            10_000 * SOL,
        )
        .unwrap();
        env.set_reference_pool(&pool_pda(&msw, &WSOL_MINT)).unwrap();
        env.enable_rewards(&pool_pda(&msw, &WSOL_MINT), true)
            .unwrap();
        env.advance(WINDOW);
        env
    }

    // --- transactions -------------------------------------------------------

    pub fn send(&mut self, ixs: &[Instruction], payer: &Keypair) -> TxResult {
        self.send_signed(ixs, payer, &[])
    }

    pub fn send_signed(
        &mut self,
        ixs: &[Instruction],
        payer: &Keypair,
        extra: &[&Keypair],
    ) -> TxResult {
        self.svm.expire_blockhash();
        let mut signers = vec![payer];
        signers.extend(extra);
        let message = Message::new(ixs, Some(&payer.pubkey()));
        let tx = Transaction::new(&signers, message, self.svm.latest_blockhash());
        self.svm
            .send_transaction(tx)
            .map_err(|e| format!("{:?}\n{}", e.err, e.meta.logs.join("\n")))
    }

    pub fn set_time(&mut self, unix: i64) {
        let mut clock: Clock = self.svm.get_sysvar();
        clock.unix_timestamp = unix;
        self.svm.set_sysvar(&clock);
    }
    pub fn now(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }
    pub fn advance(&mut self, secs: i64) {
        self.set_time(self.now() + secs);
    }

    // --- tokens -------------------------------------------------------------

    pub fn fund_sol(&mut self, to: &Pubkey, lamports: u64) {
        let account = solana_account::Account {
            lamports,
            ..Default::default()
        };
        self.svm.set_account(*to, account).unwrap();
    }

    pub fn token_program(&self, mint: &Pubkey) -> Pubkey {
        self.svm.get_account(mint).unwrap().owner
    }
    pub fn ata(&self, owner: &Pubkey, mint: &Pubkey) -> Pubkey {
        ata_address(owner, mint, &self.token_program(mint))
    }
    pub fn token(&self, address: &Pubkey) -> TokenAccount {
        let data = self.svm.get_account(address).unwrap().data;
        TokenAccount::try_deserialize(&mut &data[..]).unwrap()
    }
    pub fn balance(&self, owner: &Pubkey, mint: &Pubkey) -> u64 {
        self.token(&self.ata(owner, mint)).amount
    }
    pub fn mint(&self, address: &Pubkey) -> Mint {
        let data = self.svm.get_account(address).unwrap().data;
        Mint::try_deserialize(&mut &data[..]).unwrap()
    }

    pub fn create_ata(&mut self, owner: &Pubkey, mint: &Pubkey) -> Pubkey {
        let admin = self.admin.insecure_clone();
        let program = self.token_program(mint);
        self.send(
            &[create_associated_token_account_idempotent(
                &admin.pubkey(),
                owner,
                mint,
                &program,
            )],
            &admin,
        )
        .unwrap();
        self.ata(owner, mint)
    }

    /// Classic SPL mint controlled by the admin.
    pub fn create_mint(&mut self, decimals: u8) -> Pubkey {
        let admin = self.admin.insecure_clone();
        let mint = Keypair::new();
        let ixs = [
            system_instruction::create_account(
                &admin.pubkey(),
                &mint.pubkey(),
                SOL,
                82,
                &spl_token::ID,
            ),
            token_ix::initialize_mint2(
                &spl_token::ID,
                &mint.pubkey(),
                &admin.pubkey(),
                None,
                decimals,
            )
            .unwrap(),
        ];
        self.send_signed(&ixs, &admin, &[&mint]).unwrap();
        mint.pubkey()
    }

    /// Token-2022 mint with a metadata pointer; the whole supply goes to the admin.
    pub fn create_msw(&mut self, revoke: bool) -> Pubkey {
        let admin = self.admin.insecure_clone();
        let mint = Keypair::new();
        let key = mint.pubkey();
        let id = spl_token_2022::ID;
        let space = ExtensionType::try_calculate_account_len::<spl_token_2022::state::Mint>(&[
            ExtensionType::MetadataPointer,
        ])
        .unwrap();
        let ixs = [
            system_instruction::create_account(&admin.pubkey(), &key, SOL, space as u64, &id),
            metadata_pointer::instruction::initialize(&id, &key, None, Some(key)).unwrap(),
            token_ix::initialize_mint2(&id, &key, &admin.pubkey(), None, 9).unwrap(),
        ];
        self.send_signed(&ixs, &admin, &[&mint]).unwrap();
        self.mint_to(&key, &admin.pubkey(), 1_000_000_000 * MSW_UNIT);
        if revoke {
            let ix = token_ix::set_authority(
                &id,
                &key,
                None,
                token_ix::AuthorityType::MintTokens,
                &admin.pubkey(),
                &[],
            )
            .unwrap();
            self.send(&[ix], &admin).unwrap();
        }
        key
    }

    pub fn create_transfer_fee_mint(&mut self) -> Pubkey {
        let admin = self.admin.insecure_clone();
        let mint = Keypair::new();
        let key = mint.pubkey();
        let id = spl_token_2022::ID;
        let space = ExtensionType::try_calculate_account_len::<spl_token_2022::state::Mint>(&[
            ExtensionType::TransferFeeConfig,
        ])
        .unwrap();
        let ixs = [
            system_instruction::create_account(&admin.pubkey(), &key, SOL, space as u64, &id),
            transfer_fee::instruction::initialize_transfer_fee_config(
                &id,
                &key,
                None,
                None,
                100,
                u64::MAX,
            )
            .unwrap(),
            token_ix::initialize_mint2(&id, &key, &admin.pubkey(), None, 9).unwrap(),
        ];
        self.send_signed(&ixs, &admin, &[&mint]).unwrap();
        key
    }

    pub fn mint_to(&mut self, mint: &Pubkey, owner: &Pubkey, amount: u64) {
        let admin = self.admin.insecure_clone();
        let ata = self.create_ata(owner, mint);
        let ix = token_ix::mint_to(
            &self.token_program(mint),
            mint,
            &ata,
            &admin.pubkey(),
            &[],
            amount,
        )
        .unwrap();
        self.send(&[ix], &admin).unwrap();
    }

    pub fn wrap_sol(&mut self, owner: &Pubkey, lamports: u64) {
        let admin = self.admin.insecure_clone();
        self.fund_sol(&admin.pubkey(), 1_000_000 * SOL);
        let ata = self.create_ata(owner, &WSOL_MINT);
        let ixs = [
            system_instruction::transfer(&admin.pubkey(), &ata, lamports),
            token_ix::sync_native(&spl_token::ID, &ata).unwrap(),
        ];
        self.send(&ixs, &admin).unwrap();
    }

    pub fn give_msw(&mut self, owner: &Pubkey, amount: u64) {
        let admin = self.admin.insecure_clone();
        let to = self.create_ata(owner, &self.msw.clone());
        let from = self.ata(&admin.pubkey(), &self.msw);
        let ix = token_ix::transfer_checked(
            &spl_token_2022::ID,
            &from,
            &self.msw,
            &to,
            &admin.pubkey(),
            &[],
            amount,
            9,
        )
        .unwrap();
        self.send(&[ix], &admin).unwrap();
    }

    /// Trader with SOL for fees, WSOL and an (empty) MSW account.
    pub fn trader(&mut self, wsol: u64) -> Keypair {
        let user = Keypair::new();
        self.fund_sol(&user.pubkey(), 100 * SOL);
        self.wrap_sol(&user.pubkey(), wsol);
        let msw = self.msw;
        self.create_ata(&user.pubkey(), &msw);
        user
    }

    // --- program state ------------------------------------------------------

    pub fn pool(&self, address: &Pubkey) -> Pool {
        let data = self.svm.get_account(address).unwrap().data;
        Pool::try_deserialize(&mut &data[..]).unwrap()
    }
    pub fn config(&self) -> Config {
        let data = self.svm.get_account(&config_pda()).unwrap().data;
        Config::try_deserialize(&mut &data[..]).unwrap()
    }

    /// Vaults must always hold exactly reserves + uncollected protocol fees.
    pub fn assert_solvent(&self, address: &Pubkey) {
        let pool = self.pool(address);
        assert_eq!(
            self.token(&pool.vault_a).amount,
            pool.reserve_a + pool.protocol_fees_a
        );
        assert_eq!(
            self.token(&pool.vault_b).amount,
            pool.reserve_b + pool.protocol_fees_b
        );
    }

    // --- program instructions -----------------------------------------------

    pub fn initialize(&mut self) -> TxResult {
        let admin = self.admin.insecure_clone();
        let msw = self.msw;
        self.initialize_as(&admin, &msw)
    }

    pub fn initialize_as(&mut self, admin: &Keypair, msw: &Pubkey) -> TxResult {
        let loader = anchor_lang::solana_program::bpf_loader_upgradeable::ID;
        let ix = Instruction {
            program_id: moonswap::ID,
            accounts: moonswap::accounts::Initialize {
                admin: admin.pubkey(),
                config: config_pda(),
                msw_mint: *msw,
                reward_vault: reward_vault(),
                program: moonswap::ID,
                program_data: Pubkey::find_program_address(&[moonswap::ID.as_ref()], &loader).0,
                token_program: self.token_program(msw),
                system_program: anchor_lang::system_program::ID,
            }
            .to_account_metas(None),
            data: moonswap::instruction::Initialize {
                params: default_params(self.treasury.pubkey()),
            }
            .data(),
        };
        self.send(&[ix], admin)
    }

    pub fn update_config(&mut self, signer: &Keypair, params: ConfigParams) -> TxResult {
        let ix = Instruction {
            program_id: moonswap::ID,
            accounts: self.admin_only(signer),
            data: moonswap::instruction::UpdateConfig { params }.data(),
        };
        self.send(&[ix], signer)
    }

    pub fn admin_only(&self, signer: &Keypair) -> Vec<AccountMeta> {
        moonswap::accounts::AdminOnly {
            admin: signer.pubkey(),
            config: config_pda(),
        }
        .to_account_metas(None)
    }

    pub fn admin_pool(&mut self, signer: &Keypair, pool: &Pubkey, data: Vec<u8>) -> TxResult {
        let ix = Instruction {
            program_id: moonswap::ID,
            accounts: moonswap::accounts::AdminPool {
                admin: signer.pubkey(),
                config: config_pda(),
                pool: *pool,
            }
            .to_account_metas(None),
            data,
        };
        self.send(&[ix], signer)
    }

    pub fn set_reference_pool(&mut self, pool: &Pubkey) -> TxResult {
        let admin = self.admin.insecure_clone();
        self.admin_pool(
            &admin,
            pool,
            moonswap::instruction::SetReferencePool {}.data(),
        )
    }

    pub fn enable_rewards(&mut self, pool: &Pubkey, enabled: bool) -> TxResult {
        let admin = self.admin.insecure_clone();
        self.admin_pool(
            &admin,
            pool,
            moonswap::instruction::SetPoolRewards { enabled }.data(),
        )
    }

    pub fn create_pool(&mut self, x: &Pubkey, y: &Pubkey) -> TxResult {
        let (a, b) = if x < y { (*x, *y) } else { (*y, *x) };
        self.create_pool_raw(&a, &b)
    }

    pub fn create_pool_raw(&mut self, a: &Pubkey, b: &Pubkey) -> TxResult {
        let admin = self.admin.insecure_clone();
        let pool = pda(&[POOL_SEED, a.as_ref(), b.as_ref()]);
        let ix = Instruction {
            program_id: moonswap::ID,
            accounts: moonswap::accounts::CreatePool {
                payer: admin.pubkey(),
                pool,
                mint_a: *a,
                mint_b: *b,
                vault_a: vault_pda(&pool, a),
                vault_b: vault_pda(&pool, b),
                lp_mint: lp_pda(&pool),
                token_program_a: self.token_program(a),
                token_program_b: self.token_program(b),
                token_program: spl_token::ID,
                system_program: anchor_lang::system_program::ID,
            }
            .to_account_metas(None),
            data: moonswap::instruction::CreatePool {}.data(),
        };
        self.send(&[ix], &admin)
    }

    fn liquidity_accounts(&mut self, user: &Keypair, pool: &Pubkey) -> Vec<AccountMeta> {
        let p = self.pool(pool);
        moonswap::accounts::ModifyLiquidity {
            user: user.pubkey(),
            config: config_pda(),
            pool: *pool,
            mint_a: p.mint_a,
            mint_b: p.mint_b,
            vault_a: p.vault_a,
            vault_b: p.vault_b,
            lp_mint: p.lp_mint,
            user_a: self.create_ata(&user.pubkey(), &p.mint_a),
            user_b: self.create_ata(&user.pubkey(), &p.mint_b),
            user_lp: self.create_ata(&user.pubkey(), &p.lp_mint),
            token_program: spl_token::ID,
            token_2022_program: spl_token_2022::ID,
        }
        .to_account_metas(None)
    }

    /// Deposits; for WSOL and mintable tokens the balance is topped up first.
    pub fn add_liquidity(
        &mut self,
        user: &Keypair,
        x: &Pubkey,
        amount_x: u64,
        y: &Pubkey,
        amount_y: u64,
    ) -> TxResult {
        for (mint, amount) in [(x, amount_x), (y, amount_y)] {
            if *mint == WSOL_MINT {
                self.wrap_sol(&user.pubkey(), amount);
            } else if *mint != self.msw {
                self.mint_to(mint, &user.pubkey(), amount);
            }
        }
        let (desired_a, desired_b) = if x < y {
            (amount_x, amount_y)
        } else {
            (amount_y, amount_x)
        };
        let ix = Instruction {
            program_id: moonswap::ID,
            accounts: self.liquidity_accounts(user, &pool_pda(x, y)),
            data: moonswap::instruction::AddLiquidity {
                desired_a,
                desired_b,
                min_a: 0,
                min_b: 0,
            }
            .data(),
        };
        self.send(&[ix], user)
    }

    pub fn remove_liquidity(&mut self, user: &Keypair, pool: &Pubkey, lp_amount: u64) -> TxResult {
        let ix = Instruction {
            program_id: moonswap::ID,
            accounts: self.liquidity_accounts(user, pool),
            data: moonswap::instruction::RemoveLiquidity {
                lp_amount,
                min_a: 0,
                min_b: 0,
            }
            .data(),
        };
        self.send(&[ix], user)
    }

    pub fn collect_fees(&mut self, pool: &Pubkey, recipient: &Pubkey) -> TxResult {
        let admin = self.admin.insecure_clone();
        let p = self.pool(pool);
        let ix = Instruction {
            program_id: moonswap::ID,
            accounts: moonswap::accounts::CollectProtocolFees {
                config: config_pda(),
                pool: *pool,
                mint_a: p.mint_a,
                mint_b: p.mint_b,
                vault_a: p.vault_a,
                vault_b: p.vault_b,
                treasury_a: self.create_ata(recipient, &p.mint_a),
                treasury_b: self.create_ata(recipient, &p.mint_b),
                token_program: spl_token::ID,
                token_2022_program: spl_token_2022::ID,
            }
            .to_account_metas(None),
            data: moonswap::instruction::CollectProtocolFees {}.data(),
        };
        self.send(&[ix], &admin)
    }

    pub fn reward_opts(&self, user: &Keypair) -> RewardOpts {
        RewardOpts {
            reference_pool: Some(pool_pda(&self.msw, &WSOL_MINT)),
            volume_pool: None,
            user_msw: Some(self.ata(&user.pubkey(), &self.msw)),
        }
    }

    fn reward_accounts(&self, opts: RewardOpts) -> moonswap::accounts::RewardAccounts {
        moonswap::accounts::RewardAccounts {
            reference_pool: opts.reference_pool,
            volume_pool: opts.volume_pool,
            msw_mint: self.msw,
            reward_vault: reward_vault(),
            user_msw: opts.user_msw,
            instructions: solana_sdk_ids::sysvar::instructions::ID,
        }
    }

    pub fn swap_accounts(
        &mut self,
        user: &Keypair,
        mint_in: &Pubkey,
        mint_out: &Pubkey,
        opts: RewardOpts,
    ) -> moonswap::accounts::Swap {
        let pool = pool_pda(mint_in, mint_out);
        moonswap::accounts::Swap {
            user: user.pubkey(),
            config: config_pda(),
            pool,
            mint_in: *mint_in,
            mint_out: *mint_out,
            vault_in: vault_pda(&pool, mint_in),
            vault_out: vault_pda(&pool, mint_out),
            user_in: self.create_ata(&user.pubkey(), mint_in),
            user_out: self.create_ata(&user.pubkey(), mint_out),
            rewards: self.reward_accounts(opts),
            token_program: spl_token::ID,
            token_2022_program: spl_token_2022::ID,
        }
    }

    pub fn swap_ix(
        &mut self,
        user: &Keypair,
        mint_in: &Pubkey,
        mint_out: &Pubkey,
        amount_in: u64,
        opts: RewardOpts,
    ) -> Instruction {
        Instruction {
            program_id: moonswap::ID,
            accounts: self
                .swap_accounts(user, mint_in, mint_out, opts)
                .to_account_metas(None),
            data: moonswap::instruction::SwapExactIn {
                amount_in,
                min_amount_out: 0,
            }
            .data(),
        }
    }

    pub fn swap(
        &mut self,
        user: &Keypair,
        mint_in: &Pubkey,
        mint_out: &Pubkey,
        amount_in: u64,
    ) -> TxResult {
        let opts = self.reward_opts(user);
        let ix = self.swap_ix(user, mint_in, mint_out, amount_in, opts);
        self.send(&[ix], user)
    }

    pub fn two_hop_ix(
        &mut self,
        user: &Keypair,
        route: [&Pubkey; 3],
        amount_in: u64,
        min_amount_out: u64,
        opts: RewardOpts,
    ) -> Instruction {
        let [mint_in, mint_mid, mint_out] = route;
        let (pool_1, pool_2) = (pool_pda(mint_in, mint_mid), pool_pda(mint_mid, mint_out));
        Instruction {
            program_id: moonswap::ID,
            accounts: moonswap::accounts::TwoHop {
                user: user.pubkey(),
                config: config_pda(),
                pool_1,
                pool_2,
                mint_in: *mint_in,
                mint_mid: *mint_mid,
                mint_out: *mint_out,
                vault_1_in: vault_pda(&pool_1, mint_in),
                vault_1_out: vault_pda(&pool_1, mint_mid),
                vault_2_in: vault_pda(&pool_2, mint_mid),
                vault_2_out: vault_pda(&pool_2, mint_out),
                user_in: self.create_ata(&user.pubkey(), mint_in),
                user_out: self.create_ata(&user.pubkey(), mint_out),
                rewards: self.reward_accounts(opts),
                token_program: spl_token::ID,
                token_2022_program: spl_token_2022::ID,
            }
            .to_account_metas(None),
            data: moonswap::instruction::SwapTwoHop {
                amount_in,
                min_amount_out,
            }
            .data(),
        }
    }
}

/// ComputeBudget instructions requesting a priority fee.
pub fn priority_fee(unit_limit: u32, micro_lamports: u64) -> [Instruction; 2] {
    let ix = |tag: u8, bytes: &[u8]| Instruction {
        program_id: solana_sdk_ids::compute_budget::ID,
        accounts: vec![],
        data: [&[tag], bytes].concat(),
    };
    [
        ix(2, &unit_limit.to_le_bytes()),
        ix(3, &micro_lamports.to_le_bytes()),
    ]
}

#[track_caller]
pub fn assert_err(result: TxResult, expected: &str) {
    match result {
        Ok(_) => panic!("expected `{expected}`, but the transaction succeeded"),
        Err(e) => assert!(e.contains(expected), "expected `{expected}`, got:\n{e}"),
    }
}
