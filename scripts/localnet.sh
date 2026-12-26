#!/usr/bin/env bash
# Fresh local validator with MoonSwap deployed; the local wallet is upgrade authority.
set -euo pipefail
cd "$(dirname "$0")/.."
WALLET="${WALLET:-$HOME/.config/solana/id.json}"
[ -f "$WALLET" ] || solana-keygen new --no-bip39-passphrase --silent --outfile "$WALLET"
[ -f target/deploy/moonswap.so ] || cargo build-sbf
# Jupiter's referral program, copied once from mainnet. It collects the fees of the widget.
REFERRAL=target/referral
PROGRAM=REFER4ZgmyYx9c6He5XfaTMiGfdLwRnkV4RPp9t9iF3
PROJECT=DkiqsTrw1u1bYFumumC7sCG2S8K25qc2vemJFHyW2wJc
if [ ! -f $REFERRAL/project.json ]; then
  mkdir -p $REFERRAL
  solana program dump --url https://api.mainnet-beta.solana.com $PROGRAM $REFERRAL/program.so
  solana account --url https://api.mainnet-beta.solana.com $PROJECT --output json-compact --output-file $REFERRAL/project.json > /dev/null
fi
PROGRAM_ID=$(node -p 'require("./app/src/idl/moonswap.json").address')
exec solana-test-validator --reset --quiet --ledger test-ledger \
  --mint "$(solana-keygen pubkey "$WALLET")" \
  --upgradeable-program "$PROGRAM_ID" target/deploy/moonswap.so "$WALLET" \
  --bpf-program $PROGRAM $REFERRAL/program.so \
  --account $PROJECT $REFERRAL/project.json
