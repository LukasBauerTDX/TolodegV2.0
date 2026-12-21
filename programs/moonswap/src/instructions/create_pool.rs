use crate::{
    constants::*, errors::MoonSwapError, events::PoolCreated, oracle::Oracle, state::*, token,
};
use anchor_lang::prelude::*;
use anchor_spl::{
    token::Token,
    token_interface::{Mint, TokenAccount, TokenInterface},
};

/// Permissionless, one pool per pair, like Uniswap v2's factory.
#[derive(Accounts)]
pub struct CreatePool<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        init, payer = payer, space = 8 + Pool::INIT_SPACE,
        seeds = [POOL_SEED, mint_a.key().as_ref(), mint_b.key().as_ref()], bump,
    )]
    pub pool: Box<Account<'info, Pool>>,
    #[account(constraint = mint_a.key() < mint_b.key() @ MoonSwapError::InvalidMintOrder)]
    pub mint_a: Box<InterfaceAccount<'info, Mint>>,
    pub mint_b: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        init, payer = payer, seeds = [VAULT_SEED, pool.key().as_ref(), mint_a.key().as_ref()], bump,
        token::mint = mint_a, token::authority = pool, token::token_program = token_program_a,
    )]
    pub vault_a: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init, payer = payer, seeds = [VAULT_SEED, pool.key().as_ref(), mint_b.key().as_ref()], bump,
        token::mint = mint_b, token::authority = pool, token::token_program = token_program_b,
    )]
    pub vault_b: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init, payer = payer, seeds = [LP_MINT_SEED, pool.key().as_ref()], bump,
        mint::decimals = 9, mint::authority = pool, mint::token_program = token_program,
    )]
    pub lp_mint: Box<InterfaceAccount<'info, Mint>>,
    pub token_program_a: Interface<'info, TokenInterface>,
    pub token_program_b: Interface<'info, TokenInterface>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn create_pool(ctx: Context<CreatePool>) -> Result<()> {
    let accs = ctx.accounts;
    token::assert_supported_mint(&accs.mint_a.to_account_info())?;
    token::assert_supported_mint(&accs.mint_b.to_account_info())?;
    accs.pool.set_inner(Pool {
        mint_a: accs.mint_a.key(),
        mint_b: accs.mint_b.key(),
        vault_a: accs.vault_a.key(),
        vault_b: accs.vault_b.key(),
        lp_mint: accs.lp_mint.key(),
        reserve_a: 0,
        reserve_b: 0,
        protocol_fees_a: 0,
        protocol_fees_b: 0,
        rewards_enabled: false,
        oracle: Oracle::default(),
        bump: ctx.bumps.pool,
    });
    emit!(PoolCreated {
        pool: accs.pool.key(),
        mint_a: accs.mint_a.key(),
        mint_b: accs.mint_b.key(),
    });
    Ok(())
}
