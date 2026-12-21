use crate::{
    constants::*,
    errors::MoonSwapError,
    events::Swapped,
    math::{self, SwapAmounts},
    rewards::*,
    state::*,
    token,
};
use anchor_lang::prelude::*;
use anchor_spl::{
    token::Token,
    token_2022::Token2022,
    token_interface::{Mint, TokenAccount},
};

#[derive(Accounts)]
pub struct Swap<'info> {
    pub user: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub pool: Box<Account<'info, Pool>>,
    pub mint_in: Box<InterfaceAccount<'info, Mint>>,
    #[account(address = pool.other_mint(&mint_in.key())? @ MoonSwapError::InvalidMint)]
    pub mint_out: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, address = pool.vault_of(&mint_in.key())? @ MoonSwapError::InvalidVault)]
    pub vault_in: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, address = pool.vault_of(&mint_out.key())? @ MoonSwapError::InvalidVault)]
    pub vault_out: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, dup, token::mint = mint_in)]
    pub user_in: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, dup, token::mint = mint_out)]
    pub user_out: Box<InterfaceAccount<'info, TokenAccount>>,
    pub rewards: RewardAccounts<'info>,
    pub token_program: Program<'info, Token>,
    pub token_2022_program: Program<'info, Token2022>,
}

impl<'info> Swap<'info> {
    fn execute(
        &mut self,
        quote: impl FnOnce(u64, u64, &ConfigParams) -> Result<SwapAmounts>,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let mint_in = self.mint_in.key();
        let mint_out = self.mint_out.key();
        let params = self.config.params;

        self.pool.update_oracle(now, params.twap_window_secs);
        let (reserve_in, reserve_out) = self.pool.reserves_from(&mint_in)?;
        let swap = quote(reserve_in, reserve_out, &params)?;
        self.pool.apply_swap(&mint_in, &swap)?;

        token::transfer(
            &self.user_in,
            &self.vault_in,
            &self.mint_in,
            self.user.to_account_info(),
            swap.amount_in,
            &[],
        )?;
        pool_transfer(
            &self.pool,
            &self.vault_out,
            &self.user_out,
            &self.mint_out,
            swap.amount_out,
        )?;

        let reward = self.rewards.pay(
            &mut self.config,
            &self.user.key(),
            self.pool.rewards_enabled,
            &[
                Leg {
                    mint: mint_in,
                    amount: swap.amount_in,
                },
                Leg {
                    mint: mint_out,
                    amount: swap.amount_out,
                },
            ],
            now,
        )?;
        emit!(Swapped {
            user: self.user.key(),
            pool: self.pool.key(),
            second_pool: None,
            mint_in,
            mint_out,
            amount_in: swap.amount_in,
            amount_out: swap.amount_out,
            reward: reward.amount,
            tx_cost_lamports: reward.tx_cost_lamports,
        });
        Ok(())
    }
}

pub fn swap_exact_in(ctx: Context<Swap>, amount_in: u64, min_amount_out: u64) -> Result<()> {
    ctx.accounts.execute(|reserve_in, reserve_out, p| {
        let swap = math::swap_exact_in(
            amount_in,
            reserve_in,
            reserve_out,
            p.lp_fee_bps,
            p.protocol_fee_bps,
        )?;
        require!(
            swap.amount_out >= min_amount_out,
            MoonSwapError::SlippageExceeded
        );
        Ok(swap)
    })
}

pub fn swap_exact_out(ctx: Context<Swap>, amount_out: u64, max_amount_in: u64) -> Result<()> {
    ctx.accounts.execute(|reserve_in, reserve_out, p| {
        let swap = math::swap_exact_out(
            amount_out,
            reserve_in,
            reserve_out,
            p.lp_fee_bps,
            p.protocol_fee_bps,
        )?;
        require!(
            swap.amount_in <= max_amount_in,
            MoonSwapError::SlippageExceeded
        );
        Ok(swap)
    })
}

/// in -> mid -> out. The intermediate token moves directly from vault to vault.
#[derive(Accounts)]
pub struct TwoHop<'info> {
    pub user: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut)]
    pub pool_1: Box<Account<'info, Pool>>,
    #[account(mut)]
    pub pool_2: Box<Account<'info, Pool>>,
    pub mint_in: Box<InterfaceAccount<'info, Mint>>,
    #[account(address = pool_1.other_mint(&mint_in.key())? @ MoonSwapError::InvalidRoute)]
    pub mint_mid: Box<InterfaceAccount<'info, Mint>>,
    #[account(address = pool_2.other_mint(&mint_mid.key())? @ MoonSwapError::InvalidRoute)]
    pub mint_out: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, address = pool_1.vault_of(&mint_in.key())? @ MoonSwapError::InvalidVault)]
    pub vault_1_in: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, address = pool_1.vault_of(&mint_mid.key())? @ MoonSwapError::InvalidVault)]
    pub vault_1_out: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, address = pool_2.vault_of(&mint_mid.key())? @ MoonSwapError::InvalidVault)]
    pub vault_2_in: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, address = pool_2.vault_of(&mint_out.key())? @ MoonSwapError::InvalidVault)]
    pub vault_2_out: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, dup, token::mint = mint_in)]
    pub user_in: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, dup, token::mint = mint_out)]
    pub user_out: Box<InterfaceAccount<'info, TokenAccount>>,
    pub rewards: RewardAccounts<'info>,
    pub token_program: Program<'info, Token>,
    pub token_2022_program: Program<'info, Token2022>,
}

pub fn swap_two_hop(ctx: Context<TwoHop>, amount_in: u64, min_amount_out: u64) -> Result<()> {
    let accs = ctx.accounts;
    let now = Clock::get()?.unix_timestamp;
    let params = accs.config.params;
    let (mint_in, mint_mid, mint_out) =
        (accs.mint_in.key(), accs.mint_mid.key(), accs.mint_out.key());

    let first = hop(&mut accs.pool_1, &mint_in, amount_in, &params, now)?;
    let second = hop(&mut accs.pool_2, &mint_mid, first.amount_out, &params, now)?;
    require!(
        second.amount_out >= min_amount_out,
        MoonSwapError::SlippageExceeded
    );

    token::transfer(
        &accs.user_in,
        &accs.vault_1_in,
        &accs.mint_in,
        accs.user.to_account_info(),
        first.amount_in,
        &[],
    )?;
    pool_transfer(
        &accs.pool_1,
        &accs.vault_1_out,
        &accs.vault_2_in,
        &accs.mint_mid,
        first.amount_out,
    )?;
    pool_transfer(
        &accs.pool_2,
        &accs.vault_2_out,
        &accs.user_out,
        &accs.mint_out,
        second.amount_out,
    )?;

    let reward = accs.rewards.pay(
        &mut accs.config,
        &accs.user.key(),
        accs.pool_1.rewards_enabled && accs.pool_2.rewards_enabled,
        &[
            Leg {
                mint: mint_in,
                amount: first.amount_in,
            },
            Leg {
                mint: mint_mid,
                amount: first.amount_out,
            },
            Leg {
                mint: mint_out,
                amount: second.amount_out,
            },
        ],
        now,
    )?;
    emit!(Swapped {
        user: accs.user.key(),
        pool: accs.pool_1.key(),
        second_pool: Some(accs.pool_2.key()),
        mint_in,
        mint_out,
        amount_in: first.amount_in,
        amount_out: second.amount_out,
        reward: reward.amount,
        tx_cost_lamports: reward.tx_cost_lamports,
    });
    Ok(())
}

fn hop(
    pool: &mut Pool,
    mint_in: &Pubkey,
    amount_in: u64,
    params: &ConfigParams,
    now: i64,
) -> Result<SwapAmounts> {
    pool.update_oracle(now, params.twap_window_secs);
    let (reserve_in, reserve_out) = pool.reserves_from(mint_in)?;
    let swap = math::swap_exact_in(
        amount_in,
        reserve_in,
        reserve_out,
        params.lp_fee_bps,
        params.protocol_fee_bps,
    )?;
    pool.apply_swap(mint_in, &swap)?;
    Ok(swap)
}

fn pool_transfer<'info>(
    pool: &Account<'info, Pool>,
    from: &InterfaceAccount<'info, TokenAccount>,
    to: &InterfaceAccount<'info, TokenAccount>,
    mint: &InterfaceAccount<'info, Mint>,
    amount: u64,
) -> Result<()> {
    token::transfer(
        from,
        to,
        mint,
        pool.to_account_info(),
        amount,
        &[&[
            POOL_SEED,
            pool.mint_a.as_ref(),
            pool.mint_b.as_ref(),
            &[pool.bump],
        ]],
    )
}
