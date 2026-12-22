use anchor_lang::prelude::*;

#[error_code]
pub enum MoonSwapError {
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Result is worse than the slippage limit")]
    SlippageExceeded,
    #[msg("Not enough liquidity")]
    InsufficientLiquidity,
    #[msg("Every pool pairs a token with SOL; SOL itself cannot be the token")]
    InvalidMint,
    #[msg("Mint uses a Token-2022 extension that pools cannot support safely")]
    UnsupportedMintExtension,
    #[msg("MSW must have a fixed supply: revoke mint and freeze authority first")]
    MintNotFixedSupply,
    #[msg("Only the program's upgrade authority may initialize MoonSwap")]
    NotUpgradeAuthority,
    #[msg("Signer is not allowed to do this")]
    Unauthorized,
    #[msg("Configuration value is out of range")]
    InvalidConfig,
    #[msg("The reference pool must be the MSW/SOL pool")]
    InvalidReferencePool,
    #[msg("Margin trading is not enabled for this pool")]
    MarginDisabled,
    #[msg("Leverage is too high")]
    LeverageTooHigh,
    #[msg("The margin limit of this pool is reached")]
    OpenInterestExceeded,
    #[msg("Price is too far from its recent average, try again shortly")]
    PriceDeviation,
    #[msg("Stop orders need a pool that provides the price")]
    StopNeedsPool,
    #[msg("Neither liquidation nor stop/take-profit price is reached")]
    TriggerNotReached,
}
