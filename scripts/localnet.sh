#!/usr/bin/env bash
# Fresh local validator with MoonSwap deployed; the local wallet is upgrade authority.
set -euo pipefail
cd "$(dirname "$0")/.."
WALLET="${WALLET:-$HOME/.config/solana/id.json}"
[ -f "$WALLET" ] || solana-keygen new --no-bip39-passphrase --silent --outfile "$WALLET"
[ -f target/deploy/moonswap.so ] || cargo build-sbf
PROGRAM_ID=$(node -p 'require("./app/src/idl/moonswap.json").address')
exec solana-test-validator --reset --quiet --ledger test-ledger \
  --mint "$(solana-keygen pubkey "$WALLET")" \
  --upgradeable-program "$PROGRAM_ID" target/deploy/moonswap.so "$WALLET"
