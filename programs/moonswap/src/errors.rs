use anchor_lang::prelude::*;

#[error_code]
pub enum MoonSwapError {
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Result is worse than the slippage limit")]
    SlippageExceeded,
    #[msg("Pool does not have enough liquidity")]
    InsufficientLiquidity,
    #[msg("Mints must be passed in ascending order and differ")]
    InvalidMintOrder,
    #[msg("Mint does not belong to this pool")]
    InvalidMint,
    #[msg("Vault does not belong to this pool")]
    InvalidVault,
    #[msg("Mint uses a Token-2022 extension that pools cannot support safely")]
    UnsupportedMintExtension,
    #[msg("MSW must have a fixed supply: revoke mint and freeze authority first")]
    MintNotFixedSupply,
    #[msg("Only the program's upgrade authority may initialize MoonSwap")]
    NotUpgradeAuthority,
    #[msg("Signer is not the admin")]
    Unauthorized,
    #[msg("Configuration value is out of range")]
    InvalidConfig,
    #[msg("The reference pool must be the MSW/WSOL pool")]
    InvalidReferencePool,
    #[msg("The two hops do not share an intermediate token")]
    InvalidRoute,
}
