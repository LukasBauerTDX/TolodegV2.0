import { useWallet } from "@solana/wallet-adapter-react";
import { useCallback, useState, type ReactNode } from "react";
import { fetchResults, fetchTrades, type TradeRow } from "../lib/api.ts";
import { clock, dateTime, display, formatPrice, formatQ64, percent, sol } from "../lib/format.ts";
import { priceToNumber, spotPrice } from "../lib/math.ts";
import { SOL, big, limitPrice, reservesOf } from "../lib/moonswap.ts";
import { useRemote, useSend, type Board, type Exchange } from "../lib/useMoonSwap.ts";
import { Choice, StatusMessage } from "./ui.tsx";

const KINDS: Record<TradeRow["kind"], string> = {
  swap: "Market",
  limitOrder: "Limit/Stop",
  widget: "Market (Jupiter)",
};
type View = "orders" | "trades" | "results";

export function AccountPanel({ board, exchange }: { board: Board; exchange?: Exchange }) {
  const { publicKey } = useWallet();
  const [view, setView] = useState<View>(exchange ? "orders" : "trades");
  const orders = board.orders.filter((o) => publicKey && o.state.owner.equals(publicKey));
  return (
    <section className="panel account" aria-label="My account">
      <Choice
        label="My account"
        className="tabs"
        options={
          {
            ...(exchange && { orders: `Open orders (${orders.length})` }),
            trades: "My trades",
            results: "Results",
          } as Record<View, string>
        }
        value={view}
        onChange={setView}
      />
      {!publicKey ? (
        <p className="empty">Connect your wallet to see your trades.</p>
      ) : view === "orders" && exchange ? (
        <Orders exchange={exchange} orders={orders} />
      ) : view === "results" ? (
        <Results board={board} owner={publicKey.toBase58()} />
      ) : (
        <MyTrades board={board} trader={publicKey.toBase58()} />
      )}
    </section>
  );
}

export function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="scroll-x">
      <table className="data">
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export const Direction = ({ up, children }: { up: boolean; children: ReactNode }) => (
  <span className={`tag ${up ? "up" : "down"}`}>{children}</span>
);

function Orders({ exchange, orders }: { exchange: Exchange; orders: Exchange["orders"] }) {
  const { status, send, busy } = useSend(exchange.refresh);
  if (orders.length === 0)
    return (
      <>
        <p className="empty">No open orders.</p>
        <StatusMessage status={status} />
      </>
    );
  return (
    <>
      <Table head={["Market", "Type", "Amount", "Stop", "Limit", "Price", "Placed", "Actions"]}>
        {orders.map((order) => {
          const { state: o } = order;
          const pool = o.pool && exchange.mswPool;
          const token = exchange.tokenAt(o.tokenMint.toBase58())!;
          const input = o.isBuy ? SOL : token;
          return (
            <tr key={order.address.toBase58()}>
              <td>
                {token.symbol}/SOL{" "}
                <Direction up={o.isBuy}>{o.isBuy ? "Buy" : "Sell"}</Direction>
              </td>
              <td>{o.stopPrice.isZero() ? "Limit" : "Stop"}</td>
              <td>
                {display(big(o.amountIn), input.decimals)} {input.symbol}
              </td>
              <td>{formatQ64(big(o.stopPrice), token.decimals)}</td>
              <td>{formatQ64(limitPrice(order), token.decimals)}</td>
              <td>{pool ? formatQ64(spotPrice(reservesOf(pool)), token.decimals) : "–"}</td>
              <td>{dateTime(o.createdAt.toNumber())}</td>
              <td className="actions">
                <button
                  type="button"
                  className="ghost"
                  disabled={busy}
                  onClick={() => void send(() => exchange.client.cancelOrder(order, token))}
                >
                  Cancel
                </button>
              </td>
            </tr>
          );
        })}
      </Table>
      <StatusMessage status={status} />
    </>
  );
}

/** The widget can trade any token, so past trades may contain unknown ones. */
const learn = ({ tokenAt, learnTokens }: Board, list: { pool: string }[]) =>
  learnTokens([...new Set(list.map((l) => l.pool))].filter((pool) => !tokenAt(pool)));

function MyTrades({ board, trader }: { board: Board; trader: string }) {
  const load = useCallback(async () => {
    const trades = await fetchTrades({ trader });
    await learn(board, trades);
    return trades;
  }, [trader]);
  const { data, failed } = useRemote(load, 5_000);
  if (failed && !data)
    return <p className="empty">Trade history is unavailable right now.</p>;
  if (!data) return <p className="empty">Loading…</p>;
  if (data.length === 0) return <p className="empty">No trades yet.</p>;
  return (
    <Table head={["Time", "Market", "Type", "Amount", "Price", "Total"]}>
      {data.map((t) => {
        const token = board.tokenAt(t.pool);
        if (!token) return null;
        return (
          <tr key={t.id}>
            <td>{clock(t.time)}</td>
            <td>
              {token.symbol}/SOL <Direction up={t.isBuy}>{t.isBuy ? "Buy" : "Sell"}</Direction>
            </td>
            <td>{KINDS[t.kind]}</td>
            <td>{display(BigInt(t.tokens), token.decimals)}</td>
            <td>
              {formatPrice(priceToNumber(spotPrice({ sol: BigInt(t.sol), token: BigInt(t.tokens) }), token.decimals))}
            </td>
            <td>{sol(BigInt(t.sol))} SOL</td>
          </tr>
        );
      })}
    </Table>
  );
}

/** Sales with their profit or loss. */
function Results({ board, owner }: { board: Board; owner: string }) {
  const load = useCallback(async () => {
    const results = await fetchResults(owner);
    await learn(board, results);
    return results;
  }, [owner]);
  const { data, failed } = useRemote(load, 5_000);
  if (failed && !data) return <p className="empty">Results are unavailable right now.</p>;
  if (!data) return <p className="empty">Loading…</p>;
  if (data.length === 0)
    return <p className="empty">Sell a token you bought here to see how the trade went.</p>;
  return (
    <Table head={["Sold", "Market", "Bought at", "Sold at", "PnL"]}>
      {data.map((r) => {
        const token = board.tokenAt(r.pool);
        if (!token) return null;
        const scale = 10 ** (token.decimals - 9);
        return (
          <tr key={r.key}>
            <td>{dateTime(r.time)}</td>
            <td>
              {token.symbol}/SOL
            </td>
            <td>{formatPrice(r.entryPrice * scale)}</td>
            <td>{formatPrice(r.exitPrice * scale)}</td>
            <td>
              {sol(BigInt(r.proceeds - r.cost), true)} SOL
              <small> {percent(r.proceeds / r.cost - 1, 1, true)}</small>
            </td>
          </tr>
        );
      })}
    </Table>
  );
}
