import { useCallback, useState } from "react";
import { fetchTrades, hasHistory, type TradeRow } from "../lib/api.ts";
import { clock, compact, formatPrice } from "../lib/format.ts";
import { Q64, priceToNumber, spotPrice } from "../lib/math.ts";
import { big, reservesOf, type Order, type Pool, type Token } from "../lib/moonswap.ts";
import { useRemote } from "../lib/useMoonSwap.ts";
import { Choice } from "./ui.tsx";

const LEVELS = 8;
const STEPS = { "0.001": "0,1 %", "0.005": "0,5 %", "0.01": "1 %" };

/** Q64.64 price at which an order would be filled. */
export const limitPrice = ({ state: o }: Order) => {
  const [paid, wanted] = [big(o.amountIn), big(o.minAmountOut)];
  const [sol, tokens] = o.isBuy ? [paid, wanted] : [wanted, paid];
  return tokens > 0n ? (sol * Q64) / tokens : 0n;
};

export function MarketDepth(props: {
  pool: Pool;
  token: Token;
  orders: Order[];
  onPick: (price: number) => void;
}) {
  const [view, setView] = useState<"book" | "trades">("book");
  return (
    <section className="panel depth">
      <Choice
        label="Ansicht"
        className="tabs"
        options={{ book: "Orderbuch", trades: "Letzte Trades" }}
        value={view}
        onChange={setView}
      />
      {view === "book" ? <Book {...props} /> : <Trades {...props} />}
    </section>
  );
}

function Book(props: {
  pool: Pool;
  token: Token;
  orders: Order[];
  onPick: (price: number) => void;
}) {
  const { pool, token, orders, onPick } = props;
  const [step, setStep] = useState<keyof typeof STEPS>("0.005");
  const spot = priceToNumber(spotPrice(reservesOf(pool)), token.decimals);
  const reserve = Number(reservesOf(pool).token) / 10 ** token.decimals;
  const limits = orders
    .filter((o) => o.state.pool.equals(pool.address) && o.state.stopPrice.isZero())
    .map((o) => ({
      isBuy: o.state.isBuy,
      price: priceToNumber(limitPrice(o), token.decimals),
      tokens:
        Number(big(o.state.isBuy ? o.state.minAmountOut : o.state.amountIn)) /
        10 ** token.decimals,
    }));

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
      <td>
        <button
          type="button"
          title="Als Limit-Preis übernehmen"
          onClick={() => onPick(l.price)}
        >
          {formatPrice(l.price, spot)}
        </button>
      </td>
      <td>{compact(l.pool)}</td>
      <td>{l.orders ? compact(l.orders) : "–"}</td>
    </tr>
  );
  return (
    <>
      <table className="book">
        <thead>
          <tr>
            <th>Preis (SOL)</th>
            <th title="So viel handelt der Pool bis zu diesem Preis">Pool</th>
            <th title="Offene Limit-Orders in diesem Preisbereich">Orders</th>
          </tr>
        </thead>
        <tbody aria-label="Verkaufsseite">{asks.reverse().map((l) => row(l, "down"))}</tbody>
        <tbody>
          <tr className="mid">
            <td colSpan={3}>
              <strong>{formatPrice(spot)}</strong> SOL
            </td>
          </tr>
        </tbody>
        <tbody aria-label="Kaufseite">{bids.map((l) => row(l, "up"))}</tbody>
      </table>
      <label className="book-foot">
        Stufen
        <select value={step} onChange={(e) => setStep(e.target.value as keyof typeof STEPS)}>
          {Object.entries(STEPS)
            .sort()
            .map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
        </select>
        <span>Mengen in {token.symbol}</span>
      </label>
    </>
  );
}

function Trades({ pool, token }: { pool: Pool; token: Token }) {
  const address = pool.address.toBase58();
  const load = useCallback(() => fetchTrades({ pool: address }), [address]);
  const { data, failed } = useRemote<TradeRow[]>(load, 3_000);
  if (!hasHistory || (failed && !data)) return <p className="empty">Nicht verfügbar.</p>;
  if (!data) return <p className="empty">Lade …</p>;
  if (data.length === 0) return <p className="empty">Noch keine Trades.</p>;
  const scale = 10 ** (token.decimals - 9);
  return (
    <div className="scroll-y">
      <table className="book trades">
        <thead>
          <tr>
            <th>Preis (SOL)</th>
            <th>{token.symbol}</th>
            <th>Zeit</th>
          </tr>
        </thead>
        <tbody>
          {data.map((t) => (
            <tr key={t.id}>
              <td>
                <i className={t.isBuy ? "arrow up" : "arrow down"} role="img" aria-label={t.isBuy ? "Kauf" : "Verkauf"} />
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

