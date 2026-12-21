use anchor_lang::prelude::*;

#[event]
pub struct PoolCreated {
    pub pool: Pubkey,
    pub mint_a: Pubkey,
    pub mint_b: Pubkey,
}

#[event]
pub struct LiquidityAdded {
    pub pool: Pubkey,
    pub user: Pubkey,
    pub amount_a: u64,
    pub amount_b: u64,
    pub lp_minted: u64,
}

#[event]
pub struct LiquidityRemoved {
    pub pool: Pubkey,
    pub user: Pubkey,
    pub amount_a: u64,
    pub amount_b: u64,
    pub lp_burned: u64,
}

/// One event per order; a two-hop order is still a single order.
#[event]
pub struct Swapped {
    pub user: Pubkey,
    pub pool: Pubkey,
    pub second_pool: Option<Pubkey>,
    pub mint_in: Pubkey,
    pub mint_out: Pubkey,
    pub amount_in: u64,
    pub amount_out: u64,
    /// MSW paid to the user.
    pub reward: u64,
    /// Network fee in lamports that is included in `reward`.
    pub tx_cost_lamports: u64,
}
