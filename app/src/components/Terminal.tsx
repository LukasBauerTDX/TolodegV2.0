import { useWallet } from "@solana/wallet-adapter-react";
import { useEffect, useState } from "react";
import { fetchExternalStats, fetchStats } from "../lib/api.ts";
import { display, editablePrice, formatPrice, sol } from "../lib/format.ts";
import { priceToNumber, toQ64, tokensToLamports } from "../lib/math.ts";
import { SOL, big, limitPrice } from "../lib/moonswap.ts";
import { go } from "../lib/route.ts";
import { useBalances, useRemote, type Board, type Exchange, type Market } from "../lib/useMoonSwap.ts";
import { AccountPanel } from "./AccountPanel.tsx";
import { Chart, type Marker } from "./Chart.tsx";
import { JupiterWidget } from "./JupiterWidget.tsx";
import { MarketDepth } from "./MarketDepth.tsx";
import { Change, MarketPicker, TokenIcon, marketNumbers, type MarketNumbers } from "./Picker.tsx";
import { SpotForm } from "./SpotForm.tsx";

/** Mint of the market shown last, for returning from another page. */
let lastMarket: string | undefined;

interface Props {
  board: Board;
  /** Missing until the program is deployed: then there are only market orders. */
  exchange?: Exchange;
}

export function SpotView({ board, exchange, route }: Props & { route: string[] }) {
  const { markets } = board;
  const selected = (route[0] === "spot" ? route[1] : undefined) ?? lastMarket;
  const market = markets.find((m) => m.token.mint.toBase58() === selected) ?? markets[0];
  const mint = market?.token.mint.toBase58();
  useEffect(() => {
    lastMarket = mint;
  }, [mint]);
  if (!market) return <p className="notice">No markets yet.</p>;
  // A new market starts with an empty form.
  return <MarketView key={mint} board={board} exchange={exchange} market={market} />;
}

function MarketView({ board, exchange, market }: Props & { market: Market }) {
  const { token } = market;
  const { data: stats } = useRemote(fetchStats, 10_000);
  const { data: external } = useRemote(fetchExternalStats, 10_000);
  const [price, setPrice] = useState("");
  const markers = useMarkers(board, market);
  const numbersOf = (m: Market) => marketNumbers(m, stats, external);
  const numbers = numbersOf(market);
  const spot = numbers.price && toQ64(numbers.price * 10 ** (9 - token.decimals));

  return (
    <div className="terminal">
      <section className="panel strip" aria-label="Market">
        <MarketPicker
          markets={board.markets}
          value={market}
          numbersOf={numbersOf}
          onChange={(mint) => go(`spot/${mint}`)}
        />
        <p className="last">
          <strong>{numbers.price ? formatPrice(numbers.price) : "–"}</strong>
          <Change value={numbers.change} />
        </p>
        <Facts market={market} numbers={numbers} />
      </section>
      <Chart market={market} markers={markers} />
      <MarketDepth
        market={market}
        spot={numbers.price}
        orders={exchange?.orders}
        onPick={(p) => setPrice(editablePrice(p))}
      />
      <aside className="panel form" aria-label="Place order">
        {exchange ? (
          <SpotForm
            exchange={exchange}
            market={market}
            spot={spot || null}
            price={price}
            onPrice={setPrice}
          />
        ) : (
          <JupiterWidget widget={board.widget} mint={token.mint.toBase58()} isRefunded={false} />
        )}
        <Assets board={board} exchange={exchange} market={market} spot={spot || null} />
      </aside>
      <AccountPanel board={board} exchange={exchange} />
    </div>
  );
}

function Facts({ market, numbers }: { market: Market; numbers: MarketNumbers }) {
  const facts: [string, string][] = [];
  if (numbers.high && numbers.low)
    facts.push(
      ["24h high", formatPrice(numbers.high)],
      ["24h low", formatPrice(numbers.low)],
    );
  facts.push(
    ["24h volume", numbers.volume ?? "–"],
    ["Liquidity", numbers.liquidity ?? "–"],
    ["Source", market.pool ? "MoonSwap pool" : "Jupiter"],
  );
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

/** Own orders as lines in the chart. */
function useMarkers(board: Board, { token }: Market): Marker[] {
  const { publicKey } = useWallet();
  const number = (q64: bigint) => priceToNumber(q64, token.decimals);
  const markers: Marker[] = [];
  for (const order of board.orders) {
    if (!publicKey || !order.state.owner.equals(publicKey)) continue;
    if (!order.state.tokenMint.equals(token.mint)) continue;
    const stop = big(order.state.stopPrice);
    markers.push({
      price: number(stop || limitPrice(order)),
      label: `${stop ? "Stop" : "Limit"} ${order.state.isBuy ? "buy" : "sell"}`,
    });
  }
  return markers;
}

function Assets(props: Props & { market: Market; spot: bigint | null }) {
  const { board, exchange, market, spot } = props;
  const { publicKey } = useWallet();
  const { msw, mswPool } = exchange ?? {};
  const tokens = [SOL, market.token, ...(!msw || market.token.mint.equals(msw.mint) ? [] : [msw])];
  const balanceOf = useBalances(board.client, tokens, board.version);
  if (!publicKey) return null;
  const worth = (amount: bigint, i: number) => {
    if (i === 0) return null;
    const { reserveSol, reserveToken } = mswPool?.state ?? {};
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
