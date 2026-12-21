//! Token helpers that work for both SPL Token and Token-2022 mints.

use crate::errors::MoonSwapError;
use anchor_lang::prelude::*;
use anchor_spl::{
    token_2022::spl_token_2022::{
        self,
        extension::{BaseStateWithExtensions, ExtensionType, StateWithExtensions},
    },
    token_interface::{self, CloseAccount, Mint, TokenAccount, TransferChecked},
};

/// Extensions that can take tokens out of a vault (permanent delegate), change the
/// transferred amount (transfer fee), run foreign code (transfer hook) or block
/// transfers would break the pool's accounting, so only pure metadata is accepted.
pub fn assert_supported_mint(mint: &AccountInfo) -> Result<()> {
    if *mint.owner != spl_token_2022::ID {
        return Ok(());
    }
    let data = mint.try_borrow_data()?;
    let state = StateWithExtensions::<spl_token_2022::state::Mint>::unpack(&data)?;
    let supported = state.get_extension_types()?.iter().all(|ext| {
        matches!(
            ext,
            ExtensionType::MetadataPointer
                | ExtensionType::TokenMetadata
                | ExtensionType::GroupPointer
                | ExtensionType::TokenGroup
                | ExtensionType::GroupMemberPointer
                | ExtensionType::TokenGroupMember
        )
    });
    require!(supported, MoonSwapError::UnsupportedMintExtension);
    Ok(())
}

/// Transfers with whichever of the two token programs owns the mint.
pub fn transfer<'info>(
    from: &InterfaceAccount<'info, TokenAccount>,
    to: &InterfaceAccount<'info, TokenAccount>,
    mint: &InterfaceAccount<'info, Mint>,
    authority: AccountInfo<'info>,
    amount: u64,
    signer_seeds: &[&[&[u8]]],
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    // `InterfaceAccount<Mint>` guarantees the owner is one of the two token programs.
    let token_program = *mint.to_account_info().owner;
    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            token_program,
            TransferChecked {
                from: from.to_account_info(),
                mint: mint.to_account_info(),
                to: to.to_account_info(),
                authority,
            },
            signer_seeds,
        ),
        amount,
        mint.decimals,
    )
}

/// Closes a token account; wrapped SOL and rent arrive at `destination` as lamports.
pub fn close<'info>(
    account: &InterfaceAccount<'info, TokenAccount>,
    destination: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    signer_seeds: &[&[&[u8]]],
) -> Result<()> {
    let token_program = *account.to_account_info().owner;
    token_interface::close_account(CpiContext::new_with_signer(
        token_program,
        CloseAccount {
            account: account.to_account_info(),
            destination,
            authority,
        },
        signer_seeds,
    ))
}
