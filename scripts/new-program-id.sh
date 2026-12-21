#!/usr/bin/env bash
# Creates your own program keypair (once) and writes its address into the sources.
# Keep target/deploy/moonswap-keypair.json safe: the first deployment needs it.
set -euo pipefail
cd "$(dirname "$0")/.."
KEYPAIR=target/deploy/moonswap-keypair.json
mkdir -p target/deploy
[ -f "$KEYPAIR" ] || solana-keygen new --no-bip39-passphrase --silent --outfile "$KEYPAIR"
anchor keys sync
npm run build:program
npm run build:idl
solana-keygen pubkey "$KEYPAIR"
