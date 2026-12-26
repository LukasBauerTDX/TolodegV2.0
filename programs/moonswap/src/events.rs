use anchor_lang::prelude::*;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum TradeKind {
    Swap,
    LimitOrder,
}

/// Emitted for every trade against a pool; charts are built from these. Orders filled with
/// outside liquidity carry the token mint as `pool` and no reserves.
#[event]
pub struct Trade {
    pub pool: Pubkey,
    pub trader: Pubkey,
    pub kind: TradeKind,
    pub is_buy: bool,
    /// SOL the trader paid (buy, fee included) or received (sell, fee deducted).
    pub sol_amount: u64,
    pub token_amount: u64,
    /// Trading fee in lamports.
    pub fee: u64,
    pub reserve_sol: u64,
    pub reserve_token: u64,
    pub timestamp: i64,
}

#[event]
pub struct FeeRefunded {
    pub trader: Pubkey,
    /// Lamports of fees that were refunded.
    pub fee: u64,
    pub msw_amount: u64,
}

#[event]
pub struct PoolCreated {
    pub pool: Pubkey,
    pub token_mint: Pubkey,
}
