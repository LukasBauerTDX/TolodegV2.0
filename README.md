# MoonSwap (MSW)

A decentralized exchange for Solana with three ways to trade: **Spot** (terminal with candlestick
charts, market, limit and stop orders), **Swap** (any token to any other) and **Leverage** (long and
short up to 5×). Liquidity comes from the [0x](https://0x.org) aggregator and from MoonSwap's own
pools. The trading fee is paid in SOL and comes back **at its full value in MSW** within the same
transaction.

> **Not audited.** Before a launch with real money you need an external audit and legal advice.
> Leveraged trading can count as a financial instrument in the EU and require a licence (MiFID II,
> in Germany BaFin), and MiCA applies to the token.

## Features

| | |
| --- | --- |
| Spot | market, limit and stop orders with charts and order book |
| Swap | token to token; takes the better of 0x and MoonSwap's pool |
| Leverage | long and short up to 5×, take profit, stop loss, liquidation. Always in MoonSwap's own pools, because 0x offers neither loans nor leverage |
| Fee | 0.30% per trade, always in SOL |
| Refund | the whole trading fee in MSW: for all trades through 0x and in enabled markets |
| Pools | `x · y = k`, modelled on Uniswap v2; anyone can list a token against SOL |
| Lending | depositors fund leveraged positions and earn interest |
| Staking | MSW stakers earn half of the protocol fees in SOL |
| Wallets | Phantom, Solflare and every other Wallet Standard wallet. The app has no wallet of its own and never holds keys |

## Structure

- `programs/moonswap` – on-chain program (Rust, Anchor) and its tests
- `app` – web app (React); `app/src/lib/moonswap.ts` is the TypeScript client
- `services/api.ts` – reads all trades from the blockchain, serves price history and results, and
  passes quote requests on to 0x so that the API key stays on the server. Without it there are no
  charts and no liquidity from 0x, but trading in MoonSwap's pools still works
- `services/keeper.ts` – executes orders, take profit, stop loss and liquidations, and passes
  protocol fees on to stakers and treasury
- `services/tokens.json` – tokens offered through 0x
- `scripts` – setup, administration, demo markets, stand-in for 0x, end-to-end test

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
npm run mock-0x                   # terminal 2: stand-in for 0x, see below
npm run demo                      # terminal 3: two demo tokens traded at random

export ZEROEX_URL=http://127.0.0.1:8788 GECKO_URL=http://127.0.0.1:8788/api/v2
export TOKEN_LIST=deployments/mock-tokens.json
npm run api                       # terminal 4, with the variables above
npm run keeper                    # terminal 5, with the variables above
VITE_RPC_URL=http://127.0.0.1:8899 VITE_API_URL=http://127.0.0.1:8787 npm run dev
```

On the local network the app has a button for test SOL. Phantom signs the transactions and the app
sends them through its own connection. Phantom may show a warning because it does not know the
local network.

0x only works on mainnet. `mock-0x` answers in its format and trades the tokens ORBIT and NOVA in
two local pools. Without the variables, API and keeper run without 0x.

Tests:

```bash
npm run build:program && npm run test:program   # program in a simulated Solana
npm run test:client                             # calculations in the client
npm run test:api                                # results of trades, answers of 0x
npm run test:e2e                                # client, keeper, API and stand-in for 0x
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
- `api`: `RPC_URL`, `PORT` (8787), `DB`, `ZEROEX_API_KEY`, `APP_ORIGIN` (address of the app, e.g.
  `https://moonswap.example`; other websites then cannot use up your 0x quota), `LOOKUP_TABLE`,
  `TOKEN_LIST`, `TRUST_PROXY=1` behind a reverse proxy
- `keeper`: `RPC_URL`, `WALLET` with some SOL, `ZEROEX_API_KEY`

Serve the API through a reverse proxy with HTTPS. App, API and keeper query the RPC server every
few seconds. Public servers throttle that, so production needs an RPC provider of your own.

**Liquidity from 0x** (mainnet only):

1. Create an API key in the [0x dashboard](https://dashboard.0x.org) and pass it to `api` and
   `keeper` as `ZEROEX_API_KEY`. It must never get into the web app.
2. `setup` prints the address of a lookup table and stores it in `deployments/`. If the API runs on
   another machine, pass it as `LOOKUP_TABLE`. Without it, long routes do not fit into a
   transaction.
3. Check `services/tokens.json`: compare every address with the project's own website before launch.
   Traders can use other tokens by entering the address.
4. Give the keeper enough SOL: it advances the amount of every limit order it fills through 0x and
   gets it back in the same transaction. The balance limits the size of the orders it can fill.

The requests follow the [0x documentation](https://docs.0x.org/solana/guides/get-started) as of
December 2026, but have only run against the stand-in so far. Start with small amounts and your own
key before you open it to others. The app asks for v0 transactions, because web3.js 1.x cannot build
the newer v1 ones; 0x says that large trades can get worse prices that way. Charts of these tokens come from GeckoTerminal's free API, about
30 requests a minute.

Enable markets (`npm run admin` lists all commands):

```bash
npm run admin -- market <mint> refund    # refunds in MSW
npm run admin -- market <mint> margin    # refunds and margin trading
```

## Rules in detail

**Fee.** In MoonSwap's pools 0.25% goes to liquidity providers and 0.05% to the protocol. For trades
through 0x the whole 0.30% goes to the protocol, half of it to stakers. The fee comes off the SOL
side of the trade; between two other tokens it is taken from the SOL balance. The program collects
and refunds it, but the app adds it: anyone may trade through 0x without MoonSwap, and without a
refund. The price from 0x already contains the fees of the exchanges it uses, which are not
refunded.

**Route.** Spot and Swap take whichever pays out more after fees, 0x or MoonSwap's pool. Pools without
refunds are only used if 0x has no route.

**Refund.** Fee in SOL ÷ MSW price, paid from a reserve only the program can move. The price is the
higher of the current price and its 10-minute average, so briefly pushing the MSW price down gains
nothing. Solana's network fee is not refunded. When the daily limit or the reserve is used up,
trading continues without refunds. MSW has a fixed supply, so the reserve is finite.

**Limit and stop orders.** The program holds the amount until the order fills; you can cancel at any
time. Orders fill completely or not at all, never worse than the limit price (fee included). Stops
react to the 60-second average rather than to single spikes. If the price falls below the limit
price of a stop, the order stays open. For tokens without a MoonSwap pool there are limit orders but
no stops; a keeper fills them as soon as a route through 0x offers the price. The owner gets what the
route guarantees, and what it yields beyond that stays with the keeper.

**Leverage.** Longs borrow SOL and buy the token, shorts borrow the token and sell it, both in the
real pool. The loss is limited to the collateral of the position. At most 10% of the pool reserve
can be borrowed per market and direction. Positions with less than 8% equity are liquidated,
provided that the current price *and* the 60-second average are below that and at most 5% apart.
Borrow rate: 5% a year plus up to 45% depending on utilization.

**Staking.** Half of the protocol fee (`stakerShareBps`) goes to MSW stakers in SOL, the rest to
the treasury. Collected fees are paid out evenly over seven days, so staking just for the moment of
a payout earns nothing. There is no lock-up. While nobody stakes, rewards wait.

**Results.** The profit shown for spot trades is measured against the average price paid on MoonSwap,
including fees but without refunds.

## Risks for operators

- **Wash trading.** Trading back and forth gains a normal trader nothing: the refund at most
  offsets the fee. Someone who owns most of a pool, however, gets the 0.25% LP fee back *and* the
  refund; staking a large share of all MSW adds to that. Only enable pools with widely
  distributed liquidity. For trades through 0x half of the fee goes to stakers, so whoever holds most
  of the staked MSW gets part of it back on top of the refund. The daily limit caps the damage.
- **Selling pressure.** Every refunded fee puts new MSW into circulation. In its own pools the
  protocol only takes in a sixth of the fee and cannot buy back all refunded MSW with it.
- **Dependence on 0x.** If 0x is down, changes its API or blocks your key, only MoonSwap's own
  pools remain. The app simulates every transaction before the wallet signs it, and the trader's
  minimum applies, but the instructions themselves come from 0x.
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
- **Legal texts.** You still have to add an imprint, terms and a privacy policy.
