# MoonSwap (MSW)

A trading site for Solana that you can host at home. Market orders run through
[Jupiter's free widget](https://developers.jup.ag/docs/tool-kits/plugin), which finds the best price
across Solana's exchanges. There are no accounts: visitors connect a wallet such as Phantom, and
the site never holds their keys. Your share of the fees arrives in your own wallet as SOL.

> **Not audited.** The site works without MoonSwap's own on-chain program. Before you deploy that
> program with real money you need an external audit. Get legal advice before you open the site to
> others: operating a trading site and issuing a token can require a licence in the EU (MiCA, in
> Germany BaFin).

## What works when

| | From the start | After deploying the program |
| --- | --- | --- |
| Swap | any token, through Jupiter | |
| Spot | charts, market orders, trade history, results | limit orders, stop orders for MSW |
| Leverage | long and short on SOL, BTC and ETH up to 20x, with take profit and stop loss | |
| Fees | to your wallet, as SOL | |
| MSW | | token, MSW/SOL pool, staking, fees back in MSW |

## Fees

| Order | Trader pays | You receive |
| --- | --- | --- |
| Market, through Jupiter | 0.50% | 0.40% |
| Leverage, at Jupiter Perps | 0.06% plus price impact and hourly borrow fee | nothing |
| Limit, filled through Jupiter | 0.10% | 0.05%, the other half goes to MSW stakers |
| Market for MSW, in its own pool | 0.40% | 0.075%; 0.25% goes to liquidity providers, 0.075% to stakers |
| Limit and stop for MSW | 0.10% | shared in the same proportion as above |

- **Why 0.50%?** Jupiter's widget accepts 0.50% to 2.55% and keeps a fifth of it. So 0.50% is the
  least a trader can pay, and it leaves exactly 0.40%.
- **Why are limit orders not in the widget?** It has none, and Jupiter's own limit orders do not
  support fees for other sites. MoonSwap's program holds the order instead, and the keeper fills it
  through Jupiter.
- Jupiter picks the token its fee is taken in, preferably SOL. If that is a token without a fee
  account, the swap goes through **without a fee for you**. SOL, USDC and USDT are set up by default.
- **Leverage** runs entirely at [Jupiter Perps](https://developers.jup.ag/docs/perps), which offers no
  documented share for other sites. Jupiter calls this API a work in progress, so it may change
  without notice. An empty `PERPS_URL=` in `.env` hides the page.
- The split with stakers is `stakerShareBps` (`npm run admin -- set stakerShareBps 0` turns it off).

**Fees back in MSW** (needs the program). Limit orders and trades in the MSW pool pay the refund out
at once. The server reads fees of the widget from the blockchain, and traders collect them under
*Earn → Fee refunds*. The refund is the fee in SOL ÷ MSW price, using the higher of the current price
and its 10-minute average. The program enforces a daily limit and never pays the same fee twice.

## Host it on a Raspberry Pi

Tested as containers on a PC; the images exist for the Pi's processor (arm64), too. You need Ubuntu
Server 64-bit and about 0.1 SOL.

**1. Install Docker** and a service that announces the name of the Pi in your home network:

```bash
sudo apt update && sudo apt install -y git avahi-daemon docker.io docker-buildx docker-compose-v2
sudo usermod -aG docker $USER      # then log out and in again
```

**2. Get MoonSwap** and enter your settings:

```bash
git clone <address of this repository> moonswap && cd moonswap
cp .env.example .env
sed -i "s/^SITE_ADDRESS=.*/SITE_ADDRESS=$(hostname).local/" .env
nano .env                          # FEE_WALLET = address of your own wallet
docker compose build               # takes a few minutes
```

**3. Create the operator wallet.** The server needs a small wallet of its own to pay network fees and
to receive your fees before it passes them on. **Never use your main wallet for this**: its key is
stored in `secrets/operator.json` on the Pi.

```bash
docker compose run --rm tools npm run -s wallet
```

Send 0.1 SOL to the address it shows, and keep a copy of `secrets/operator.json` in a safe place.

**4. Open the fee accounts** at Jupiter. This is a real transaction and costs about 0.01 SOL in
deposits:

```bash
docker compose run --rm tools npm run -s referral -- --mainnet
```

**5. Start:**

```bash
docker compose up -d
```

**6. Trust the certificate** once on every device that uses the site, because wallets only work over
HTTPS. Open `http://<hostname>.local/ca.crt` and install the file as a trusted root certificate:

- Windows: open it → *Install certificate* → *Trusted Root Certification Authorities*
- macOS: open it in Keychain Access → set to *Always trust*
- iPhone: install the profile, then *Settings → General → About → Certificate Trust Settings*
- Android: *Settings → Security → Install a certificate → CA certificate*
- Firefox has its own list: *Settings → Certificates → Authorities → Import*

Then open `https://<hostname>.local`.

To try it from one computer without a certificate, open a tunnel instead with
`ssh -L 8787:localhost:8787 <user>@<hostname>.local` and visit `http://localhost:8787`.

**Good to know**

- Logs: `docker compose logs -f`. Update: `git pull && docker compose up -d --build`.
- The keeper looks for fees when it starts and then once an hour. Amounts below 0.02 SOL wait.
  Everything but SOL is claimed and swapped to SOL in one transaction, directly to `FEE_WALLET`.
- The public Solana server is slow and limits requests. Put the address of your own plan into
  `RPC_URL`; visitors never see it.
- The database in `data/` can be deleted: everything is read from the blockchain again.
- Keep the site inside your home network until you have sorted out the legal side. For the internet
  you need a domain that points to your connection and ports 80 and 443 forwarded to the Pi. Set the
  domain as `SITE_ADDRESS`; the certificate then comes from Let's Encrypt and step 6 is not needed.

## Structure

- `app` – web app (React); `app/src/lib/moonswap.ts` is the client of the program
- `services/api.ts` – the server: web app, prices, history, refunds, and access to Solana
- `services/keeper.ts` – executes orders and sends fees to their owner. **It has to run**, or no order
  fills and no fee arrives
- `services/referral.ts`, `services/collect.ts` – fee accounts at Jupiter and what happens to them
- `services/tokens.json` – markets on the Spot page. Compare every address with the project's own
  website before you add one
- `programs/moonswap` – on-chain program (Rust, Anchor) and its tests
- `scripts` – setup, administration, stand-in for Jupiter, end-to-end test

## Develop

You need Rust, Node 22.13 or later, [Solana CLI 4.5](https://docs.anza.xyz/cli/install),
`cargo install cargo-build-sbf --locked` and `cargo install anchor-cli --version 1.2.2 --locked`.

```bash
npm install
npm run build:program
npm run localnet                  # terminal 1: local blockchain with MoonSwap
POOL_SOL=10000 npm run setup      # terminal 2: MSW, refund reserve, MSW/SOL pool, staking
npm run mock-jupiter              # terminal 2: stand-in for Jupiter, trades two demo tokens

export JUPITER_URL=http://127.0.0.1:8788 GECKO_URL=http://127.0.0.1:8788/api/v2
export WIDGET_URL=http://127.0.0.1:8788/plugin-v1.js TOKEN_LIST=deployments/mock-tokens.json
export REFERRAL_MINTS=ORBIT FEE_WALLET=<any address>
npm run referral                  # terminal 3, with the variables above
npm run api                       # terminal 3
npm run keeper                    # terminal 4, with the variables above
npm run dev                       # terminal 5: http://localhost:5173
```

Jupiter only works on mainnet. The stand-in answers in the format of its API, but shows just a box in
place of the widget. Jupiter's referral program is the real one, copied from mainnet.

```bash
npm run test:program    # program in a simulated Solana
npm run test:client     # calculations in the client
npm run test:api        # results, reading swaps, format of Jupiter
npm run test:e2e        # everything together; needs localnet and setup, but no other service
```

## Deploy the program

Do this from a PC, not from the Pi, and on devnet first.

```bash
npm run new-program-id      # once: your own program address. Keep the key
                            # target/deploy/moonswap-keypair.json safe!
npm run build:program
solana program deploy target/deploy/moonswap.so \
  --program-id target/deploy/moonswap-keypair.json --url <network>
RPC_URL=… FEE_WALLET=<your wallet> OPERATOR=<operator wallet of the Pi> npm run setup
```

`setup` has to run with the wallet that deployed the program. On mainnet add `-- --mainnet`; `admin`
wants that, too. Deploying takes a deposit of about 4.5 SOL, and the MSW pool needs SOL on top.
Commit the new program address, bring it to the Pi, put the `LOOKUP_TABLE` that `setup` prints into
`.env` and run `docker compose up -d --build`.

More settings for `setup`: `WALLET`, `MSW_SUPPLY` (1 billion), `MSW_REFUNDS` (600 million reserve),
`POOL_MSW` (10 million) and `POOL_SOL` (10), which set the starting price, `DAILY_REFUND_CAP`
(1 million), `MSW_METADATA_URI`. `npm run admin` lists all later changes.

The keeper advances the amount of a limit order and gets it back in the same transaction. The SOL in
the operator wallet therefore limits the size of the orders it can fill.

## Rules of the program

- **Pool.** `x · y = k`, modelled on Uniswap v2, always against SOL.
- **Orders.** The program holds the amount until the order fills; you can cancel at any time. Orders
  fill completely or not at all, never worse than the limit price (fee included). Stops exist for MSW
  only and react to the 60-second average rather than to single spikes.
- **Staking.** Collected fees are paid out evenly over seven days, so staking just for the moment of
  a payout earns nothing. There is no lock-up.
- **Results.** Profit is measured against the average price paid on this site, without refunds.

## Risks for operators

- **Operator wallet.** Whoever gets into the Pi can take its SOL and future widget fees, and can claim
  refunds up to the daily limit. Only keep in it what the keeper needs. `npm run admin -- set
  refundOperator <address>` replaces it for refunds.
- **Dependence on Jupiter.** Widget, routes and fee accounts are Jupiter's. If it is down or changes
  its rules, market orders stop, except for MSW. The widget's code comes straight from Jupiter's
  server and runs inside the site.
- **Leverage.** Most retail traders lose money with it. Offering it to the public counts as a regulated
  service in the EU, even if someone else runs it. Hide the page unless you have cleared that.
- **Refunds cost more than you earn.** With the program, traders get 0.50% back in MSW while you
  receive 0.40% in SOL. Whoever trades with themselves effectively buys MSW from the reserve at the
  market price, up to the daily limit. Every refund adds selling pressure, and the reserve is finite.
- **Admin.** Can change fees (at most 5% in total), the stakers' share and limits, but cannot empty
  the pool, stakes or the refund reserve, nor block withdrawals.
- **Upgrade authority.** Whoever holds it can replace the program and thus everything. Move it to a
  multisig or give it up before launch, likewise the admin role (`npm run admin -- propose …`, then
  `accept`).
- **Legal texts.** You still have to add an imprint, terms and a privacy policy. Visitors' browsers
  contact Jupiter directly.
