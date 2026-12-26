import { useCallback, useState } from "react";
import { fetchTrades, type TradeRow } from "../lib/api.ts";
import { clock, compact, formatPrice } from "../lib/format.ts";
import { priceToNumber, spotPrice } from "../lib/math.ts";
import { big, limitPrice, reservesOf, type Order, type Pool, type Token } from "../lib/moonswap.ts";
import { useRemote, type Market } from "../lib/useMoonSwap.ts";
import { Choice } from "./ui.tsx";

const LEVELS = 8;
const STEPS = { "0.001": "0.1%", "0.005": "0.5%", "0.01": "1%" };

interface Limit {
  isBuy: boolean;
  price: number;
  tokens: number;
}
/** Open limit orders of everyone in this market. */
const limitsOf = (orders: Order[], token: Token): Limit[] =>
  orders
    .filter((o) => o.state.tokenMint.equals(token.mint) && o.state.stopPrice.isZero())
    .map((o) => ({
      isBuy: o.state.isBuy,
      price: priceToNumber(limitPrice(o), token.decimals),
      tokens:
        Number(big(o.state.isBuy ? o.state.minAmountOut : o.state.amountIn)) / 10 ** token.decimals,
    }));

export function MarketDepth(props: {
  market: Market;
  spot: number | null;
  /** Missing until limit orders are possible. */
  orders?: Order[];
  onPick: (price: number) => void;
}) {
  const { market, spot, orders, onPick } = props;
  const { token, pool } = market;
  const [view, setView] = useState<"book" | "trades">(orders ? "book" : "trades");
  const limits = limitsOf(orders ?? [], token);
  return (
    <section className="panel depth">
      <Choice
        label="View"
        className="tabs"
        options={
          {
            ...(orders && { book: pool ? "Order book" : "Limit orders" }),
            trades: "Recent trades",
          } as Record<"book" | "trades", string>
        }
        value={view}
        onChange={setView}
      />
      {view === "trades" ? (
        <Trades address={(pool?.address ?? token.mint).toBase58()} token={token} />
      ) : pool ? (
        <Book pool={pool} token={token} limits={limits} onPick={onPick} />
      ) : (
        <Limits token={token} spot={spot} limits={limits} onPick={onPick} />
      )}
    </section>
  );
}

const PriceCell = (props: { price: number; like: number; onPick: (price: number) => void }) => (
  <td>
    <button type="button" title="Use as limit price" onClick={() => props.onPick(props.price)}>
      {formatPrice(props.price, props.like)}
    </button>
  </td>
);
const Mid = ({ price, span }: { price: number | null; span: number }) => (
  <tbody>
    <tr className="mid">
      <td colSpan={span}>
        <strong>{price ? formatPrice(price) : "–"}</strong> SOL
      </td>
    </tr>
  </tbody>
);

/** Without a pool there is no depth to show, only what others are waiting for. */
function Limits(props: {
  token: Token;
  spot: number | null;
  limits: Limit[];
  onPick: (price: number) => void;
}) {
  const { token, spot, limits, onPick } = props;
  const side = (isBuy: boolean) =>
    limits
      .filter((l) => l.isBuy === isBuy)
      .sort((a, b) => (isBuy ? b.price - a.price : a.price - b.price))
      .slice(0, LEVELS);
  const row = (l: Limit, i: number) => (
    <tr key={i} className={l.isBuy ? "up" : "down"}>
      <PriceCell price={l.price} like={spot ?? l.price} onPick={onPick} />
      <td>{compact(l.tokens)}</td>
      <td>{compact(l.tokens * l.price)}</td>
    </tr>
  );
  return (
    <>
      <table className="book">
        <thead>
          <tr>
            <th>Price (SOL)</th>
            <th>{token.symbol}</th>
            <th>SOL</th>
          </tr>
        </thead>
        <tbody aria-label="Asks">{side(false).reverse().map(row)}</tbody>
        <Mid price={spot} span={3} />
        <tbody aria-label="Bids">{side(true).map(row)}</tbody>
      </table>
      {limits.length === 0 && <p className="empty">No open limit orders.</p>}
      <p className="hint">
        Market orders are routed through Jupiter, which combines the liquidity of Solana's exchanges.
      </p>
    </>
  );
}

function Book(props: {
  pool: Pool;
  token: Token;
  limits: Limit[];
  onPick: (price: number) => void;
}) {
  const { pool, token, limits, onPick } = props;
  const [step, setStep] = useState<keyof typeof STEPS>("0.005");
  const spot = priceToNumber(spotPrice(reservesOf(pool)), token.decimals);
  const reserve = Number(reservesOf(pool).token) / 10 ** token.decimals;

  /** Tokens the pool trades until its price has moved by `share`. */
  const traded = (share: number) => Math.abs(reserve * (1 - 1 / Math.sqrt(1 + share)));
  const side = (sign: 1 | -1) =>
    Array.from({ length: LEVELS }, (_, i) => {
      const [from, to] = [sign * Number(step) * i, sign * Number(step) * (i + 1)];
      const [low, high] = [spot * (1 + Math.min(from, to)), spot * (1 + Math.max(from, to))];
      return {
        price: spot * (1 + to),
        pool: traded(to) - traded(from),
        total: traded(to),
        orders: limits
          .filter((l) => l.isBuy === sign < 0 && l.price >= low && l.price < high)
          .reduce((sum, l) => sum + l.tokens, 0),
      };
    });
  const [asks, bids] = [side(1), side(-1)];
  const widest = Math.max(asks.at(-1)!.total, bids.at(-1)!.total);
  const row = (l: (typeof asks)[number], tone: "up" | "down") => (
    <tr
      key={l.price}
      className={tone}
      style={{ "--share": `${(l.total / widest) * 100}%` } as React.CSSProperties}
    >
      <PriceCell price={l.price} like={spot} onPick={onPick} />
      <td>{compact(l.pool)}</td>
      <td>{l.orders ? compact(l.orders) : "–"}</td>
    </tr>
  );
  return (
    <>
      <table className="book">
        <thead>
          <tr>
            <th>Price (SOL)</th>
            <th title="What the pool trades until it reaches this price">Pool</th>
            <th title="Open limit orders in this price range">Orders</th>
          </tr>
        </thead>
        <tbody aria-label="Asks">{asks.reverse().map((l) => row(l, "down"))}</tbody>
        <Mid price={spot} span={3} />
        <tbody aria-label="Bids">{bids.map((l) => row(l, "up"))}</tbody>
      </table>
      <label className="book-foot">
        Steps
        <select value={step} onChange={(e) => setStep(e.target.value as keyof typeof STEPS)}>
          {Object.entries(STEPS)
            .sort()
            .map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
        </select>
        <span>Amounts in {token.symbol}</span>
      </label>
    </>
  );
}

function Trades({ address, token }: { address: string; token: Token }) {
  const load = useCallback(() => fetchTrades({ pool: address }), [address]);
  const { data, failed } = useRemote<TradeRow[]>(load, 3_000);
  if (failed && !data) return <p className="empty">Not available.</p>;
  if (!data) return <p className="empty">Loading…</p>;
  if (data.length === 0) return <p className="empty">No trades yet.</p>;
  const scale = 10 ** (token.decimals - 9);
  return (
    <div className="scroll-y">
      <table className="book trades">
        <thead>
          <tr>
            <th>Price (SOL)</th>
            <th>{token.symbol}</th>
            <th>Time</th>
          </tr>
        </thead>
        <tbody>
          {data.map((t) => (
            <tr key={t.id}>
              <td>
                <i className={t.isBuy ? "arrow up" : "arrow down"} role="img" aria-label={t.isBuy ? "Buy" : "Sell"} />
                {formatPrice(t.price * scale)}
              </td>
              <td>{compact(Number(t.tokens) / 10 ** token.decimals)}</td>
              <td>{clock(t.time)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

