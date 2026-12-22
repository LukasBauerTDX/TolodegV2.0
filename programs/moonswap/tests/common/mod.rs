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
use moonswap::{constants::*, instructions::OpenParams, state::*};
use solana_clock::Clock;
use solana_keypair::Keypair;
use solana_message::Message;
use solana_signer::Signer as _;
use solana_transaction::Transaction;

pub const SOL: u64 = 1_000_000_000;
pub const MSW_UNIT: u64 = 1_000_000_000;
/// One TOKEN from `listed_token`.
pub const UNIT: u64 = 1_000_000;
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
pub fn pool_pda(token: &Pubkey) -> Pubkey {
    pda(&[POOL_SEED, token.as_ref()])
}
pub fn vault_pda(pool: &Pubkey, mint: &Pubkey) -> Pubkey {
    pda(&[VAULT_SEED, pool.as_ref(), mint.as_ref()])
}
pub fn lp_pda(pool: &Pubkey) -> Pubkey {
    pda(&[LP_MINT_SEED, pool.as_ref()])
}
pub fn lend_pda(mint: &Pubkey) -> Pubkey {
    pda(&[LEND_SEED, mint.as_ref()])
}
pub fn lend_vault(mint: &Pubkey) -> Pubkey {
    pda(&[LEND_VAULT_SEED, lend_pda(mint).as_ref()])
}
pub fn share_mint(mint: &Pubkey) -> Pubkey {
    pda(&[SHARE_MINT_SEED, lend_pda(mint).as_ref()])
}
pub fn stake_pool() -> Pubkey {
    pda(&[STAKE_POOL_SEED])
}
pub fn stake_pda(owner: &Pubkey) -> Pubkey {
    pda(&[STAKE_SEED, owner.as_ref()])
}
pub fn order_pda(owner: &Pubkey, id: u64) -> Pubkey {
    pda(&[ORDER_SEED, owner.as_ref(), &id.to_le_bytes()])
}
pub fn position_pda(owner: &Pubkey, id: u64) -> Pubkey {
    pda(&[POSITION_SEED, owner.as_ref(), &id.to_le_bytes()])
}
pub fn escrows(account: &Pubkey) -> (Pubkey, Pubkey) {
    (
        pda(&[ESCROW_TOKEN_SEED, account.as_ref()]),
        pda(&[ESCROW_SOL_SEED, account.as_ref()]),
    )
}

pub fn ix(accounts: impl ToAccountMetas, data: impl InstructionData) -> Instruction {
    Instruction {
        program_id: moonswap::ID,
        accounts: accounts.to_account_metas(None),
        data: data.data(),
    }
}

pub fn default_params(treasury: Pubkey) -> ConfigParams {
    ConfigParams {
        treasury,
        lp_fee_bps: 25,
        protocol_fee_bps: 5,
        staker_share_bps: 5_000,
        refund_bps: 10_000,
        daily_refund_cap: 1_000_000 * MSW_UNIT,
        price_window_secs: WINDOW as u32,
        max_leverage: 5,
        maintenance_margin_bps: 800,
    }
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

    /// Initialized, reward vault filled, MSW/WSOL pool (1 SOL = 1000 MSW) set
    /// as price source.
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
        env.create_pool(&msw).unwrap();
        env.add_liquidity(&admin, &msw, 10_000_000 * MSW_UNIT, 10_000 * SOL)
            .unwrap();
        env.set_reference_pool(&msw).unwrap();
        env.create_stake_pool().unwrap();
        env.set_features(&msw, true, false).unwrap();
        env
    }

    /// Token (6 decimals) with a vetted pool of 100 000 TOKEN and 1000 SOL.
    pub fn listed_token(&mut self) -> Pubkey {
        let admin = self.admin.insecure_clone();
        let token = self.create_mint(6);
        self.create_pool(&token).unwrap();
        self.add_liquidity(&admin, &token, 100_000 * UNIT, 1_000 * SOL)
            .unwrap();
        self.set_features(&token, true, true).unwrap();
        token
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

    /// Uninvited transfer into any token account.
    pub fn donate(&mut self, mint: &Pubkey, to: &Pubkey, amount: u64) {
        let admin = self.admin.insecure_clone();
        self.mint_to(mint, &admin.pubkey(), amount);
        let from = self.ata(&admin.pubkey(), mint);
        let ix = spl_token::instruction::transfer(
            &spl_token::ID,
            &from,
            to,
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

    fn state<T: AccountDeserialize>(&self, address: &Pubkey) -> T {
        let data = self.svm.get_account(address).unwrap().data;
        T::try_deserialize(&mut &data[..]).unwrap()
    }
    pub fn pool(&self, token: &Pubkey) -> Pool {
        self.state(&pool_pda(token))
    }
    pub fn config(&self) -> Config {
        self.state(&config_pda())
    }
    pub fn lend_pool(&self, mint: &Pubkey) -> LendPool {
        self.state(&lend_pda(mint))
    }
    pub fn position(&self, owner: &Pubkey, id: u64) -> Position {
        self.state(&position_pda(owner, id))
    }
    pub fn exists(&self, address: &Pubkey) -> bool {
        self.svm
            .get_account(address)
            .is_some_and(|a| a.lamports > 0)
    }
    pub fn lamports(&self, address: &Pubkey) -> u64 {
        self.svm.get_balance(address).unwrap_or(0)
    }

    /// Vaults must always hold exactly what the books say.
    #[track_caller]
    pub fn assert_solvent(&self, token: &Pubkey) {
        let pool = self.pool(token);
        assert_eq!(self.token(&pool.vault_token).amount, pool.reserve_token);
        assert_eq!(
            self.token(&pool.vault_sol).amount,
            pool.reserve_sol + pool.lp_fees + pool.protocol_fees
        );
        for mint in [token, &WSOL_MINT] {
            if self.exists(&lend_pda(mint)) {
                assert_eq!(
                    self.token(&lend_vault(mint)).amount,
                    self.lend_pool(mint).cash
                );
            }
        }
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
            accounts: self.admin_only(signer).to_account_metas(None),
            data: moonswap::instruction::UpdateConfig { params }.data(),
        };
        self.send(&[ix], signer)
    }

    pub fn admin_only(&self, signer: &Keypair) -> moonswap::accounts::AdminOnly {
        moonswap::accounts::AdminOnly {
            admin: signer.pubkey(),
            config: config_pda(),
        }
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

    pub fn set_reference_pool(&mut self, token: &Pubkey) -> TxResult {
        let admin = self.admin.insecure_clone();
        self.admin_pool(
            &admin,
            &pool_pda(token),
            moonswap::instruction::SetReferencePool {}.data(),
        )
    }

    pub fn set_features(&mut self, token: &Pubkey, refunds: bool, margin: bool) -> TxResult {
        let admin = self.admin.insecure_clone();
        self.admin_pool(
            &admin,
            &pool_pda(token),
            moonswap::instruction::SetPoolFeatures { refunds, margin }.data(),
        )
    }

    pub fn create_pool(&mut self, token: &Pubkey) -> TxResult {
        let admin = self.admin.insecure_clone();
        let pool = pool_pda(token);
        let accounts = moonswap::accounts::CreatePool {
            payer: admin.pubkey(),
            pool,
            token_mint: *token,
            wsol_mint: WSOL_MINT,
            vault_token: vault_pda(&pool, token),
            vault_sol: vault_pda(&pool, &WSOL_MINT),
            lp_mint: lp_pda(&pool),
            mint_token_program: self.token_program(token),
            token_program: spl_token::ID,
            system_program: anchor_lang::system_program::ID,
        };
        self.send(
            &[ix(accounts, moonswap::instruction::CreatePool {})],
            &admin,
        )
    }

    pub fn market(&self, token: &Pubkey) -> moonswap::accounts::MarketAccounts {
        let pool = pool_pda(token);
        moonswap::accounts::MarketAccounts {
            pool,
            token_mint: *token,
            wsol_mint: WSOL_MINT,
            vault_token: vault_pda(&pool, token),
            vault_sol: vault_pda(&pool, &WSOL_MINT),
        }
    }

    pub fn refunds(&self, trader: &Pubkey) -> moonswap::accounts::RefundAccounts {
        let trader_msw = self.ata(trader, &self.msw);
        moonswap::accounts::RefundAccounts {
            reference_pool: Some(pool_pda(&self.msw)),
            msw_mint: self.msw,
            reward_vault: reward_vault(),
            trader_msw: self.exists(&trader_msw).then_some(trader_msw),
        }
    }

    fn liquidity_accounts(
        &mut self,
        user: &Keypair,
        token: &Pubkey,
    ) -> moonswap::accounts::ModifyLiquidity {
        let (user, lp_mint) = (user.pubkey(), lp_pda(&pool_pda(token)));
        moonswap::accounts::ModifyLiquidity {
            user,
            config: config_pda(),
            market: self.market(token),
            lp_mint,
            user_token: self.create_ata(&user, token),
            user_sol: self.create_ata(&user, &WSOL_MINT),
            user_lp: self.create_ata(&user, &lp_mint),
            token_program: spl_token::ID,
            token_2022_program: spl_token_2022::ID,
        }
    }

    /// Deposits after topping up the balances (except MSW, which has a fixed supply).
    pub fn add_liquidity(
        &mut self,
        user: &Keypair,
        token: &Pubkey,
        desired_token: u64,
        desired_sol: u64,
    ) -> TxResult {
        self.wrap_sol(&user.pubkey(), desired_sol);
        if *token != self.msw {
            self.mint_to(token, &user.pubkey(), desired_token);
        }
        let accounts = self.liquidity_accounts(user, token);
        let data = moonswap::instruction::AddLiquidity {
            desired_token,
            desired_sol,
            min_token: 0,
            min_sol: 0,
        };
        self.send(&[ix(accounts, data)], user)
    }

    pub fn remove_liquidity(&mut self, user: &Keypair, token: &Pubkey, lp_amount: u64) -> TxResult {
        let accounts = self.liquidity_accounts(user, token);
        let data = moonswap::instruction::RemoveLiquidity {
            lp_amount,
            min_token: 0,
            min_sol: 0,
        };
        self.send(&[ix(accounts, data)], user)
    }

    pub fn collect_fees(&mut self, token: &Pubkey, recipient: &Pubkey) -> TxResult {
        let admin = self.admin.insecure_clone();
        let accounts = moonswap::accounts::CollectProtocolFees {
            config: config_pda(),
            market: self.market(token),
            treasury_sol: self.create_ata(recipient, &WSOL_MINT),
            stake_pool: stake_pool(),
            stake_rewards: pda(&[STAKE_REWARDS_SEED]),
            token_program: spl_token::ID,
        };
        self.send(
            &[ix(accounts, moonswap::instruction::CollectProtocolFees {})],
            &admin,
        )
    }

    pub fn swap_accounts(&mut self, user: &Keypair, token: &Pubkey) -> moonswap::accounts::Swap {
        moonswap::accounts::Swap {
            user: user.pubkey(),
            config: config_pda(),
            market: self.market(token),
            user_token: self.create_ata(&user.pubkey(), token),
            user_sol: self.create_ata(&user.pubkey(), &WSOL_MINT),
            refunds: self.refunds(&user.pubkey()),
            token_program: spl_token::ID,
            token_2022_program: spl_token_2022::ID,
        }
    }

    pub fn swap_ix(
        &mut self,
        user: &Keypair,
        token: &Pubkey,
        is_buy: bool,
        amount_in: u64,
    ) -> Instruction {
        ix(
            self.swap_accounts(user, token),
            moonswap::instruction::SwapExactIn {
                is_buy,
                amount_in,
                min_amount_out: 0,
            },
        )
    }

    pub fn buy(&mut self, user: &Keypair, token: &Pubkey, lamports: u64) -> TxResult {
        let ix = self.swap_ix(user, token, true, lamports);
        self.send(&[ix], user)
    }
    pub fn sell(&mut self, user: &Keypair, token: &Pubkey, tokens: u64) -> TxResult {
        let ix = self.swap_ix(user, token, false, tokens);
        self.send(&[ix], user)
    }

    /// Trade by an outsider with fresh funds, used to move the price.
    pub fn whale_buys(&mut self, token: &Pubkey, lamports: u64) {
        let whale = self.trader(lamports);
        self.buy(&whale, token, lamports).unwrap();
    }
    pub fn whale_sells(&mut self, token: &Pubkey, tokens: u64) {
        let whale = self.trader(0);
        self.mint_to(token, &whale.pubkey(), tokens);
        self.sell(&whale, token, tokens).unwrap();
    }

    // --- staking ------------------------------------------------------------

    pub fn create_stake_pool(&mut self) -> TxResult {
        let admin = self.admin.insecure_clone();
        let accounts = moonswap::accounts::CreateStakePool {
            payer: admin.pubkey(),
            config: config_pda(),
            stake_pool: stake_pool(),
            msw_mint: self.msw,
            wsol_mint: WSOL_MINT,
            stake_vault: pda(&[STAKE_VAULT_SEED]),
            stake_rewards: pda(&[STAKE_REWARDS_SEED]),
            mint_token_program: spl_token_2022::ID,
            token_program: spl_token::ID,
            system_program: anchor_lang::system_program::ID,
        };
        self.send(
            &[ix(accounts, moonswap::instruction::CreateStakePool {})],
            &admin,
        )
    }

    pub fn stake(&mut self, owner: &Keypair, amount: u64) -> TxResult {
        let msw = self.msw;
        let accounts = moonswap::accounts::Stake {
            owner: owner.pubkey(),
            config: config_pda(),
            stake_pool: stake_pool(),
            stake: stake_pda(&owner.pubkey()),
            msw_mint: msw,
            stake_vault: pda(&[STAKE_VAULT_SEED]),
            owner_msw: self.create_ata(&owner.pubkey(), &msw),
            mint_token_program: spl_token_2022::ID,
            system_program: anchor_lang::system_program::ID,
        };
        self.send(
            &[ix(accounts, moonswap::instruction::Stake { amount })],
            owner,
        )
    }

    /// `of` is whose stake gets touched; the owner's for everyone but attackers.
    pub fn unstake(&mut self, signer: &Keypair, of: &Pubkey, amount: u64) -> TxResult {
        let msw = self.msw;
        let accounts = moonswap::accounts::Unstake {
            owner: signer.pubkey(),
            config: config_pda(),
            stake_pool: stake_pool(),
            stake: stake_pda(of),
            msw_mint: msw,
            wsol_mint: WSOL_MINT,
            stake_vault: pda(&[STAKE_VAULT_SEED]),
            stake_rewards: pda(&[STAKE_REWARDS_SEED]),
            owner_msw: self.create_ata(&signer.pubkey(), &msw),
            owner_sol: self.create_ata(&signer.pubkey(), &WSOL_MINT),
            mint_token_program: spl_token_2022::ID,
            token_program: spl_token::ID,
        };
        self.send(
            &[ix(accounts, moonswap::instruction::Unstake { amount })],
            signer,
        )
    }

    // --- orders -------------------------------------------------------------

    pub fn place_order(
        &mut self,
        owner: &Keypair,
        token: &Pubkey,
        args: moonswap::instruction::PlaceOrder,
    ) -> TxResult {
        self.place_order_in(owner, token, Some(pool_pda(token)), args)
    }

    /// `pool` is None for tokens that are not traded on MoonSwap.
    pub fn place_order_in(
        &mut self,
        owner: &Keypair,
        token: &Pubkey,
        pool: Option<Pubkey>,
        args: moonswap::instruction::PlaceOrder,
    ) -> TxResult {
        let key = owner.pubkey();
        self.create_ata(&key, token);
        let order = order_pda(&key, args.id);
        let (escrow_token, escrow_sol) = escrows(&order);
        let accounts = moonswap::accounts::PlaceOrder {
            owner: key,
            pool,
            order,
            token_mint: *token,
            wsol_mint: WSOL_MINT,
            owner_input: self.ata(&key, if args.is_buy { &WSOL_MINT } else { token }),
            escrow_token,
            escrow_sol,
            mint_token_program: self.token_program(token),
            token_program: spl_token::ID,
            system_program: anchor_lang::system_program::ID,
        };
        self.send(&[ix(accounts, args)], owner)
    }

    pub fn cancel_order(
        &mut self,
        signer: &Keypair,
        owner: &Pubkey,
        token: &Pubkey,
        id: u64,
    ) -> TxResult {
        let order = order_pda(owner, id);
        let (escrow_token, escrow_sol) = escrows(&order);
        let accounts = moonswap::accounts::CancelOrder {
            owner: signer.pubkey(),
            order,
            token_mint: *token,
            escrow_token,
            escrow_sol,
            owner_token: self.create_ata(&signer.pubkey(), token),
            token_program: spl_token::ID,
            token_2022_program: spl_token_2022::ID,
        };
        self.send(
            &[ix(accounts, moonswap::instruction::CancelOrder {})],
            signer,
        )
    }

    pub fn execute_order(
        &mut self,
        keeper: &Keypair,
        owner: &Pubkey,
        token: &Pubkey,
        id: u64,
    ) -> TxResult {
        let order = order_pda(owner, id);
        let (escrow_token, escrow_sol) = escrows(&order);
        let accounts = moonswap::accounts::ExecuteOrder {
            keeper: keeper.pubkey(),
            owner: *owner,
            config: config_pda(),
            market: self.market(token),
            order,
            escrow_token,
            escrow_sol,
            owner_token: self.ata(owner, token),
            refunds: self.refunds(owner),
            token_program: spl_token::ID,
            token_2022_program: spl_token_2022::ID,
        };
        self.send(
            &[ix(accounts, moonswap::instruction::ExecuteOrder {})],
            keeper,
        )
    }

    // --- outside liquidity ---------------------------------------------------

    pub fn fee_accounts(&self) -> moonswap::accounts::FeeAccounts {
        moonswap::accounts::FeeAccounts {
            config: config_pda(),
            stake_pool: stake_pool(),
            stake_rewards: pda(&[STAKE_REWARDS_SEED]),
            treasury: self.config().params.treasury,
            token_program: spl_token::ID,
            system_program: anchor_lang::system_program::ID,
        }
    }

    pub fn fund_treasury(&mut self) {
        let treasury = self.treasury.pubkey();
        self.svm.airdrop(&treasury, SOL).unwrap();
    }

    pub fn pay_fee(&mut self, payer: &Keypair, lamports: u64) -> TxResult {
        let msw = self.msw;
        self.create_ata(&payer.pubkey(), &msw);
        let accounts = moonswap::accounts::PayFee {
            payer: payer.pubkey(),
            fees: self.fee_accounts(),
            refunds: self.refunds(&payer.pubkey()),
            token_2022_program: spl_token_2022::ID,
        };
        self.send(
            &[ix(accounts, moonswap::instruction::PayFee { lamports })],
            payer,
        )
    }

    pub fn fill_order(
        &mut self,
        keeper: &Keypair,
        owner: &Pubkey,
        token: &Pubkey,
        id: u64,
        amount_out: u64,
    ) -> TxResult {
        let order = order_pda(owner, id);
        let (escrow_token, escrow_sol) = escrows(&order);
        let accounts = moonswap::accounts::FillOrder {
            keeper: keeper.pubkey(),
            owner: *owner,
            order,
            token_mint: *token,
            escrow_token,
            escrow_sol,
            owner_token: self.ata(owner, token),
            keeper_token: self.create_ata(&keeper.pubkey(), token),
            fees: self.fee_accounts(),
            refunds: self.refunds(owner),
            token_2022_program: spl_token_2022::ID,
        };
        self.send(
            &[ix(
                accounts,
                moonswap::instruction::FillOrder { amount_out },
            )],
            keeper,
        )
    }

    // --- lending and margin -------------------------------------------------

    pub fn create_lend_pool(&mut self, mint: &Pubkey) -> TxResult {
        let admin = self.admin.insecure_clone();
        let accounts = moonswap::accounts::CreateLendPool {
            payer: admin.pubkey(),
            lend_pool: lend_pda(mint),
            mint: *mint,
            vault: lend_vault(mint),
            share_mint: share_mint(mint),
            mint_token_program: self.token_program(mint),
            token_program: spl_token::ID,
            system_program: anchor_lang::system_program::ID,
        };
        self.send(
            &[ix(accounts, moonswap::instruction::CreateLendPool {})],
            &admin,
        )
    }

    fn lend_accounts(&mut self, user: &Keypair, mint: &Pubkey) -> moonswap::accounts::Lend {
        moonswap::accounts::Lend {
            user: user.pubkey(),
            lend_pool: lend_pda(mint),
            mint: *mint,
            vault: lend_vault(mint),
            share_mint: share_mint(mint),
            user_token: self.create_ata(&user.pubkey(), mint),
            user_shares: self.create_ata(&user.pubkey(), &share_mint(mint)),
            token_program: spl_token::ID,
            token_2022_program: spl_token_2022::ID,
        }
    }

    pub fn lend(&mut self, user: &Keypair, mint: &Pubkey, amount: u64) -> TxResult {
        if *mint == WSOL_MINT {
            self.wrap_sol(&user.pubkey(), amount);
        } else {
            self.mint_to(mint, &user.pubkey(), amount);
        }
        let accounts = self.lend_accounts(user, mint);
        self.send(
            &[ix(accounts, moonswap::instruction::Lend { amount })],
            user,
        )
    }

    pub fn withdraw(&mut self, user: &Keypair, mint: &Pubkey, shares: u64) -> TxResult {
        let accounts = self.lend_accounts(user, mint);
        self.send(
            &[ix(accounts, moonswap::instruction::Withdraw { shares })],
            user,
        )
    }

    pub fn open(&mut self, owner: &Keypair, token: &Pubkey, params: OpenParams) -> TxResult {
        let mint = if params.is_long { WSOL_MINT } else { *token };
        self.open_with(owner, token, params, &mint)
    }

    pub fn open_with(
        &mut self,
        owner: &Keypair,
        token: &Pubkey,
        params: OpenParams,
        borrowed: &Pubkey,
    ) -> TxResult {
        let key = owner.pubkey();
        let position = position_pda(&key, params.id);
        let (escrow_token, escrow_sol) = escrows(&position);
        let accounts = moonswap::accounts::OpenPosition {
            owner: key,
            config: config_pda(),
            market: self.market(token),
            token_mint: *token,
            wsol_mint: WSOL_MINT,
            position,
            owner_sol: self.ata(&key, &WSOL_MINT),
            escrow_token,
            escrow_sol,
            lend_pool: lend_pda(borrowed),
            vault: lend_vault(borrowed),
            refunds: self.refunds(&key),
            mint_token_program: self.token_program(token),
            token_program: spl_token::ID,
            token_2022_program: spl_token_2022::ID,
            system_program: anchor_lang::system_program::ID,
        };
        self.send(
            &[ix(accounts, moonswap::instruction::OpenPosition { params })],
            owner,
        )
    }

    pub fn close_ix(
        &mut self,
        authority: &Pubkey,
        owner: &Pubkey,
        token: &Pubkey,
        id: u64,
        min_payout: u64,
    ) -> Instruction {
        let position = position_pda(owner, id);
        let (escrow_token, escrow_sol) = escrows(&position);
        let borrowed = if self.position(owner, id).is_long {
            WSOL_MINT
        } else {
            *token
        };
        let accounts = moonswap::accounts::ClosePosition {
            authority: *authority,
            owner: *owner,
            config: config_pda(),
            market: self.market(token),
            position,
            escrow_token,
            escrow_sol,
            lend_pool: lend_pda(&borrowed),
            vault: lend_vault(&borrowed),
            refunds: self.refunds(owner),
            token_program: spl_token::ID,
            token_2022_program: spl_token_2022::ID,
        };
        ix(
            accounts,
            moonswap::instruction::ClosePosition { min_payout },
        )
    }

    pub fn close(
        &mut self,
        authority: &Keypair,
        owner: &Pubkey,
        token: &Pubkey,
        id: u64,
    ) -> TxResult {
        let ix = self.close_ix(&authority.pubkey(), owner, token, id, 0);
        self.send(&[ix], authority)
    }
}

#[track_caller]
pub fn assert_err(result: TxResult, expected: &str) {
    match result {
        Ok(_) => panic!("expected `{expected}`, but the transaction succeeded"),
        Err(e) => assert!(e.contains(expected), "expected `{expected}`, got:\n{e}"),
    }
}
