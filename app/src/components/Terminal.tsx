import { useWallet } from "@solana/wallet-adapter-react";
import { useEffect, useState } from "react";
import { fetchExternalStats, fetchStats } from "../lib/api.ts";
import { display, editablePrice, formatPrice, percent, sol } from "../lib/format.ts";
import { priceToNumber, toQ64, tokensToLamports } from "../lib/math.ts";
import { SOL, big, lendStats, limitPrice, viewPosition } from "../lib/moonswap.ts";
import { go } from "../lib/route.ts";
import { useBalances, useRemote, type Exchange, type Market } from "../lib/useMoonSwap.ts";
import { AccountPanel } from "./AccountPanel.tsx";
import { Chart, type Marker } from "./Chart.tsx";
import { MarginForm } from "./MarginForm.tsx";
import { MarketDepth } from "./MarketDepth.tsx";
import { Change, MarketPicker, TokenIcon, marketNumbers, type MarketNumbers } from "./Picker.tsx";
import { SpotForm } from "./SpotForm.tsx";

type Mode = "spot" | "leverage";
interface Props {
  exchange: Exchange;
  route: string[];
}

/** Mint of the market shown last, for returning from another page. */
const lastMarket: Partial<Record<Mode, string>> = {};

export const SpotView = (props: Props) => <Terminal {...props} mode="spot" />;
export const LeverageView = (props: Props) => <Terminal {...props} mode="leverage" />;

function Terminal({ exchange, route, mode }: Props & { mode: Mode }) {
  const markets =
    mode === "spot"
      ? exchange.markets
      : exchange.markets.filter((m) => m.pool?.state.marginEnabled);
  const selected = (route[0] === mode ? route[1] : undefined) ?? lastMarket[mode];
  const market = markets.find((m) => m.token.mint.toBase58() === selected) ?? markets[0];
  const mint = market?.token.mint.toBase58();
  useEffect(() => {
    lastMarket[mode] = mint;
  }, [mode, mint]);
  if (!market)
    return (
      <p className="notice">
        {mode === "spot" ? "No markets yet." : "Leverage is not enabled for any market yet."}
      </p>
    );
  // A new market starts with an empty form.
  return <MarketView key={mint} {...{ exchange, mode, markets, market }} />;
}

function MarketView(props: {
  exchange: Exchange;
  mode: Mode;
  markets: Market[];
  market: Market;
}) {
  const { exchange, mode, markets, market } = props;
  const { token, pool } = market;
  const { data: stats } = useRemote(fetchStats, 10_000);
  const { data: external } = useRemote(fetchExternalStats, 10_000);
  const [price, setPrice] = useState("");
  const markers = useMarkers(exchange, market);
  const numbersOf = (m: Market) => marketNumbers(m, stats, external);
  const numbers = numbersOf(market);
  const spot = numbers.price && toQ64(numbers.price * 10 ** (9 - token.decimals));

  return (
    <div className={`terminal ${mode}`}>
      <section className="panel strip" aria-label="Market">
        <MarketPicker
          markets={markets}
          value={market}
          numbersOf={numbersOf}
          onChange={(mint) => go(`${mode}/${mint}`)}
        />
        <p className="last">
          <strong>{numbers.price ? formatPrice(numbers.price) : "–"}</strong>
          <Change value={numbers.change} />
        </p>
        <Facts exchange={exchange} market={market} mode={mode} numbers={numbers} />
      </section>
      <Chart market={market} markers={markers} />
      <MarketDepth
        market={market}
        spot={numbers.price}
        orders={exchange.orders}
        onPick={(p) => setPrice(editablePrice(p))}
      />
      <aside className="panel form" aria-label="Place order">
        {mode === "leverage" ? (
          <MarginForm exchange={exchange} pool={pool!} />
        ) : (
          <SpotForm
            exchange={exchange}
            market={market}
            spot={spot || null}
            price={price}
            onPrice={setPrice}
          />
        )}
        <Assets exchange={exchange} market={market} spot={spot || null} />
      </aside>
      <AccountPanel exchange={exchange} initial={mode === "leverage" ? "positions" : "orders"} />
    </div>
  );
}

function Facts(props: {
  exchange: Exchange;
  market: Market;
  mode: Mode;
  numbers: MarketNumbers;
}) {
  const { exchange, market, mode, numbers } = props;
  const facts: [string, string][] = [];
  if (numbers.high && numbers.low)
    facts.push(
      ["24h high", formatPrice(numbers.high)],
      ["24h low", formatPrice(numbers.low)],
    );
  facts.push(["24h volume", numbers.volume ?? "–"], ["Liquidity", numbers.liquidity ?? "–"]);
  if (mode === "leverage") {
    const rate = (mint: typeof SOL.mint) => {
      const lend = exchange.lendPoolFor(mint);
      return lend ? percent(lendStats(lend).borrowRate, 1) : "–";
    };
    facts.push(["Borrow long / short p.a.", `${rate(SOL.mint)} / ${rate(market.token.mint)}`]);
  } else {
    const isRefunded = !market.pool || market.pool.state.refundsEnabled;
    facts.push(
      ["Liquidity source", market.pool ? "MoonSwap pool" : "0x aggregator"],
      ["Trading fee", isRefunded ? "refunded in MSW" : "no refund"],
    );
  }
  return (
    <dl>
      {facts.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Own orders and positions as lines in the chart. */
function useMarkers(exchange: Exchange, { token, pool }: Market): Marker[] {
  const { publicKey } = useWallet();
  const number = (q64: bigint) => priceToNumber(q64, token.decimals);
  const markers: Marker[] = [];
  for (const order of exchange.orders) {
    if (!publicKey || !order.state.owner.equals(publicKey)) continue;
    if (!order.state.tokenMint.equals(token.mint)) continue;
    const stop = big(order.state.stopPrice);
    markers.push({
      price: number(stop || limitPrice(order)),
      label: `${stop ? "Stop" : "Limit"} ${order.state.isBuy ? "buy" : "sell"}`,
    });
  }
  for (const position of exchange.positions) {
    if (!pool || !position.state.pool.equals(pool.address)) continue;
    const { isLong } = position.state;
    const lend = exchange.lendPoolFor(isLong ? SOL.mint : token.mint);
    if (!lend) continue;
    const view = viewPosition(position, pool, lend, exchange.config);
    markers.push(
      { price: number(view.entryPrice), label: isLong ? "Long" : "Short" },
      { price: number(view.liquidationPrice), label: "Liquidation" },
    );
  }
  return markers;
}

function Assets(props: { exchange: Exchange; market: Market; spot: bigint | null }) {
  const { exchange, market, spot } = props;
  const { publicKey } = useWallet();
  const { msw, config } = exchange;
  const tokens = [SOL, market.token, ...(market.token.mint.equals(msw.mint) ? [] : [msw])];
  const balanceOf = useBalances(exchange.client, tokens, exchange.version);
  if (!publicKey) return null;
  const reference = exchange.pools.find((p) => config.referencePool?.equals(p.address));
  const worth = (amount: bigint, i: number) => {
    if (i === 0) return null;
    const { reserveSol, reserveToken } = reference?.state ?? {};
    const price =
      i === 1
        ? spot
        : reserveSol && reserveToken && (big(reserveSol) << 64n) / big(reserveToken);
    return price ? `≈ ${sol(tokensToLamports(amount, price))} SOL` : null;
  };
  return (
    <section className="assets" aria-label="Balances">
      <h2>Balances</h2>
      <ul>
        {tokens.map((token, i) => {
          const amount = balanceOf(token);
          return (
            <li key={token.mint.toBase58()}>
              <TokenIcon token={token} />
              {token.symbol}
              <span>
                {amount === undefined ? "–" : display(amount, token.decimals)}
                {amount !== undefined && <small>{worth(amount, i)}</small>}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
