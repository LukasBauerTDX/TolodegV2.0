# MoonSwap (MSW)

A decentralized exchange for Solana modelled on Uniswap v2, with a trading terminal (candlestick
charts, limit and stop orders, leveraged long and short), MSW staking and a social feed. The
trading fee is paid in SOL and comes back **at its full value in MSW** within the same transaction.

> **Not audited.** Before a launch with real money you need an external audit and legal advice.
> Leveraged trading can count as a financial instrument in the EU and require a licence (MiFID II,
> in Germany BaFin), and MiCA applies to the token.

## Features

| | |
| --- | --- |
| Pools | `x · y = k`; anyone can list a token against SOL |
| Fee | 0.30% per trade, always in SOL: 0.25% to liquidity providers, 0.05% protocol fee |
| Refund | the whole trading fee in MSW, in enabled markets |
| Orders | market, limit, stop; token → token swaps go through SOL |
| Margin | long and short up to 5×, take profit, stop loss, liquidation |
| Lending | depositors fund margin positions and earn interest |
| Staking | MSW stakers earn half of the protocol fees in SOL |
| Social | a profile per wallet, posts, replies, likes, follows, sharing of verified trades |
| Wallets | Phantom, Solflare and every other Wallet Standard wallet. The app has no wallet of its own and never holds keys |

## Structure

- `programs/moonswap` – on-chain program (Rust, Anchor) and its tests
- `app` – web app (React); `app/src/lib/moonswap.ts` is the TypeScript client
- `services/api.ts` – reads all trades from the blockchain and serves price history, profiles and
  posts. Without it there are no charts and no social area, but trading still works
- `services/keeper.ts` – executes orders, take profit, stop loss and liquidations, and passes
  protocol fees on to stakers and treasury
- `scripts` – setup, administration, demo markets, end-to-end test

**A keeper has to be running**, otherwise no limit order fills and no position is liquidated: a
Solana program cannot act on its own. Anyone may run one and earns 0.0002 SOL per execution, plus
1% of the position size for liquidations.

## Run locally

You need Rust, Node 22.13 or later, [Solana CLI 4.5](https://docs.anza.xyz/cli/install),
`cargo install cargo-build-sbf --locked` and `cargo install anchor-cli --version 1.2.2 --locked`.

```bash
npm install
npm run build:program
npm run localnet                  # terminal 1: local blockchain with MoonSwap
POOL_SOL=10000 npm run setup      # terminal 2: MSW, refund reserve, MSW/SOL pool, staking
npm run api                       # terminal 2
npm run keeper                    # terminal 3
npm run demo                      # terminal 4: two demo tokens traded at random
VITE_RPC_URL=http://127.0.0.1:8899 VITE_API_URL=http://127.0.0.1:8787 npm run dev
```

On the local network the app has a button for test SOL. Phantom signs the transactions and the app
sends them through its own connection. Phantom may show a warning because it does not know the
local network.

Tests:

```bash
npm run build:program && npm run test:program   # program in a simulated Solana
npm run test:client                             # calculations in the client
npm run test:api                                # sign-in, profiles, posts, shared trades
npm run test:e2e                                # client, keeper and API on the local network
```

## Launch on devnet or mainnet

```bash
npm run new-program-id      # once: your own program address. Keep the key
                            # target/deploy/moonswap-keypair.json safe!
solana program deploy target/deploy/moonswap.so \
  --program-id target/deploy/moonswap-keypair.json --url devnet
RPC_URL=https://api.devnet.solana.com npm run setup
VITE_RPC_URL=… VITE_API_URL=https://<your-api> npm run build    # result: app/dist
```

`setup` has to run with the wallet that deployed the program. On mainnet it requires
`npm run setup -- --mainnet`, and so do `keeper` and `admin`. Environment variables:

- `setup`: `WALLET`, `TREASURY`, `MSW_SUPPLY` (1 billion), `MSW_REFUNDS` (600 million reserve),
  `POOL_MSW` (10 million) and `POOL_SOL` (10), which set the starting price, `DAILY_REFUND_CAP`
  (1 million), `MSW_METADATA_URI`
- `api`: `RPC_URL`, `PORT` (8787), `DB`, `APP_ORIGIN` (**required in production**: address of the
  app, e.g. `https://moonswap.example`; sign-in is only offered to it), `MODERATORS` (wallet
  addresses, comma separated), `TRUST_PROXY=1` behind a reverse proxy
- `keeper`: `RPC_URL`, `WALLET` with some SOL

Serve the API through a reverse proxy with HTTPS. App, API and keeper query the RPC server every
few seconds. Public servers throttle that, so production needs an RPC provider of your own.

Enable markets (`npm run admin` lists all commands):

```bash
npm run admin -- market <mint> refund    # refunds in MSW
npm run admin -- market <mint> margin    # refunds and margin trading
```

## Rules in detail

**Refund.** Fee in SOL ÷ MSW price, paid from a reserve only the program can move. The price is the
higher of the current price and its 10-minute average, so briefly pushing the MSW price down gains
nothing. Solana's network fee is not refunded. When the daily limit or the reserve is used up,
trading continues without refunds. MSW has a fixed supply, so the reserve is finite.

**Limit and stop orders.** The program holds the amount until the order fills; you can cancel at any
time. Orders fill completely or not at all, never worse than the limit price (fee included). Stops
react to the 60-second average rather than to single spikes. If the price falls below the limit
price of a stop, the order stays open.

**Margin.** Longs borrow SOL and buy the token, shorts borrow the token and sell it, both in the
real pool. The loss is limited to the collateral of the position. At most 10% of the pool reserve
can be borrowed per market and direction. Positions with less than 8% equity are liquidated,
provided that the current price *and* the 60-second average are below that and at most 5% apart.
Borrow rate: 5% a year plus up to 45% depending on utilization.

**Staking.** Half of the protocol fee (`stakerShareBps`) goes to MSW stakers in SOL, the rest to
the treasury. Collected fees are paid out evenly over seven days, so staking just for the moment of
a payout earns nothing. There is no lock-up. While nobody stakes, rewards wait.

**Profiles and posts.** Signing in means signing a text message with the wallet; it costs nothing
and cannot move funds. Profiles and posts are stored in the API's database, not on the blockchain.
A shared trade carries figures the server computes from on-chain data, and everyone can share only
their own. For spot trades the profit is measured against the average price paid on MoonSwap,
including fees but without refunds.

## Risks for operators

- **Wash trading.** Trading back and forth gains a normal trader nothing: the refund at most
  offsets the fee. Someone who owns most of a pool, however, gets the 0.25% LP fee back *and* the
  refund; staking a large share of all MSW adds to that. Only enable pools with widely
  distributed liquidity; the daily limit caps the damage.
- **Selling pressure.** Every refunded fee puts new MSW into circulation. The protocol only takes
  in a sixth of the fee and cannot buy back all refunded MSW with it.
- **Lenders carry losses.** If the price falls faster than positions can be liquidated, or
  liquidity is withdrawn, the proceeds may not be enough. All markets share the same SOL lending
  pool, so one bad market affects everyone. Only enable margin for deep, vetted pools: in thin
  pools even the average can be manipulated.
- **Admin.** Can change fees (at most 5% in total), the stakers' share, limits and enabled markets,
  but cannot empty pools, lending pools, stakes or the refund reserve, nor block withdrawals.
  Raising the maintenance margin can make open positions liquidatable, though.
- **Upgrade authority.** Whoever holds it can replace the code and thus everything. Move it to a
  multisig or give it up before launch, likewise the admin role (`npm run admin -- propose …`, then
  `accept`) and the treasury.
- **Tokens.** Token-2022 mints with transfer fee, transfer hook, permanent delegate and the like are
  rejected. Anyone can create a token with any name, which is why the app always shows the start of
  the mint address.
- **User content.** You host what users write and are responsible for it (in the EU: Digital
  Services Act, GDPR). Wallets listed in `MODERATORS` see reported posts and can remove any post.
  Users can delete their posts and their whole profile. You still have to add an imprint, terms
  and a privacy policy.
- **Backups.** Trades can be read from the blockchain again, profiles and posts cannot. Back up the
  database, for example with `sqlite3 moonswap-….db ".backup copy.db"`.
