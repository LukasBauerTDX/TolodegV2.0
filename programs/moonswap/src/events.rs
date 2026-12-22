use anchor_lang::prelude::*;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum TradeKind {
    Swap,
    LimitOrder,
    OpenPosition,
    ClosePosition,
    Liquidation,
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
    pub fee: u64,
    pub msw_amount: u64,
}

/// Trading fee of a swap that used outside liquidity in the same transaction.
#[event]
pub struct FeePaid {
    pub payer: Pubkey,
    pub fee: u64,
    /// Fee rate the app was supposed to charge, to tell the size of the trade.
    pub fee_bps: u16,
    pub timestamp: i64,
}

#[event]
pub struct PoolCreated {
    pub pool: Pubkey,
    pub token_mint: Pubkey,
}

#[event]
pub struct PositionClosed {
    pub position: Pubkey,
    pub pool: Pubkey,
    pub owner: Pubkey,
    pub is_long: bool,
    pub liquidated: bool,
    pub collateral: u64,
    /// Trades that opened and closed the position.
    pub entry_sol: u64,
    pub entry_token: u64,
    pub exit_sol: u64,
    pub exit_token: u64,
    pub opened_at: i64,
    pub closed_at: i64,
    /// Lamports paid out to the owner, without account rent and keeper tip.
    pub payout: u64,
    /// Debt the lenders could not recover, in units of the borrowed asset.
    pub bad_debt: u64,
}
