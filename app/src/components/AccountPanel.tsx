import { useWallet } from "@solana/wallet-adapter-react";
import { useCallback, useState, type ReactNode } from "react";
import { fetchTrades, hasHistory, type TradeRow } from "../lib/api.ts";
import { clock, display, editablePrice, formatPrice, formatQ64, percent, sol } from "../lib/format.ts";
import { parsePrice, priceToNumber, spotPrice } from "../lib/math.ts";
import {
  SOL,
  big,
  reservesOf,
  viewPosition,
  type Position,
  type Token,
} from "../lib/moonswap.ts";
import { useRemote, useSend, type Exchange } from "../lib/useMoonSwap.ts";
import { limitPrice } from "./OrderBook.tsx";
import { Choice, StatusMessage } from "./ui.tsx";

/** Of the position size: with leverage, the payout moves by a multiple of the price. */
const CLOSE_SLIPPAGE = 100n;
const KINDS: Record<TradeRow["kind"], string> = {
  swap: "Markt",
  limitOrder: "Limit/Stop",
  openPosition: "Margin eröffnet",
  closePosition: "Margin geschlossen",
  liquidation: "Liquidation",
};
type View = "positions" | "orders" | "trades";

export function AccountPanel({ exchange }: { exchange: Exchange }) {
  const { publicKey } = useWallet();
  const [view, setView] = useState<View>("positions");
  const orders = exchange.orders.filter((o) => publicKey && o.state.owner.equals(publicKey));
  return (
    <section className="panel account" aria-label="Mein Konto">
      <Choice
        label="Mein Konto"
        className="tabs"
        options={{
          positions: `Positionen (${exchange.positions.length})`,
          orders: `Offene Orders (${orders.length})`,
          trades: "Meine Trades",
        }}
        value={view}
        onChange={setView}
      />
      {!publicKey ? (
        <p className="empty">Verbinde deine Wallet, um Positionen und Orders zu sehen.</p>
      ) : view === "positions" ? (
        <Positions exchange={exchange} />
      ) : view === "orders" ? (
        <Orders exchange={exchange} orders={orders} />
      ) : (
        <MyTrades exchange={exchange} trader={publicKey.toBase58()} />
      )}
    </section>
  );
}

function Table({ head, children }: { head: string[]; children: ReactNode }) {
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

const Direction = ({ up, children }: { up: boolean; children: ReactNode }) => (
  <span className={`tag ${up ? "up" : "down"}`}>{children}</span>
);

function Positions({ exchange }: { exchange: Exchange }) {
  const { client, config, msw, positions } = exchange;
  const { status, send, busy } = useSend(exchange.refresh);
  const [editing, setEditing] = useState<string | null>(null);
  if (positions.length === 0)
    return (
      <>
        <p className="empty">Keine offenen Positionen.</p>
        <StatusMessage status={status} />
      </>
    );
  const head = ["Markt", "Größe", "Einstieg", "Kurs", "Liquidation", "PnL", "TP / SL", "Aktionen"];
  return (
    <>
      <Table head={head}>
        {positions.map((position) => {
          const { state: p } = position;
          const pool = exchange.poolAt(p.pool);
          const token = pool && exchange.tokenOf(pool);
          const lend = pool && exchange.lendPoolFor(p.isLong ? SOL.mint : pool.state.tokenMint);
          if (!pool || !token || !lend) return null;
          const view = viewPosition(position, pool, lend, config);
          const key = position.address.toBase58();
          const q64 = (n: bigint) => formatQ64(n, token.decimals);
          const minimum = view.equity - (view.value * CLOSE_SLIPPAGE) / 10_000n;
          const close = () =>
            send((user) =>
              client.closePosition(
                user,
                position,
                token,
                minimum > 0n ? minimum : 0n,
                config,
                msw,
              ),
            );
          return (
            <tr key={key}>
              <td>
                {token.symbol}/SOL{" "}
                <Direction up={p.isLong}>
                  {p.isLong ? "Long" : "Short"}{" "}
                  {view.leverage.toLocaleString("de-DE", { maximumFractionDigits: 1 })}×
                </Direction>
              </td>
              <td>{sol(view.value)} SOL</td>
              <td>{q64(view.entryPrice)}</td>
              <td>{q64(spotPrice(reservesOf(pool)))}</td>
              <td>{q64(view.liquidationPrice)}</td>
              <td>
                {sol(view.pnl, true)} SOL
                <small> {percent(Number(view.pnl) / Number(big(p.collateral)), 1, true)}</small>
              </td>
              <td>
                {editing === key ? (
                  <Triggers
                    position={position}
                    token={token}
                    busy={busy}
                    onSave={async (profit, loss) => {
                      if (await send(() => client.setTriggers(position, profit, loss)))
                        setEditing(null);
                    }}
                  />
                ) : (
                  `${q64(big(p.takeProfit))} / ${q64(big(p.stopLoss))}`
                )}
              </td>
              <td className="actions">
                <button
                  type="button"
                  className="ghost"
                  onClick={() => setEditing(editing === key ? null : key)}
                >
                  {editing === key ? "Abbrechen" : "TP/SL"}
                </button>
                <button type="button" className="ghost" disabled={busy} onClick={() => void close()}>
                  Schließen
                </button>
              </td>
            </tr>
          );
        })}
      </Table>
      <StatusMessage status={status} />
      <p className="hint">
        PnL nach Zinsen, Gebühr und Preiseinfluss beim Schließen, ohne die MSW-Erstattung.
      </p>
    </>
  );
}

function Triggers(props: {
  position: Position;
  token: Token;
  busy: boolean;
  onSave: (profit: bigint, loss: bigint) => Promise<void>;
}) {
  const { decimals } = props.token;
  const initial = (value: bigint) =>
    value > 0n ? editablePrice(priceToNumber(value, decimals)) : "";
  const [profit, setProfit] = useState(initial(big(props.position.state.takeProfit)));
  const [loss, setLoss] = useState(initial(big(props.position.state.stopLoss)));
  // Empty means "none"; null marks something that is not a price.
  const parse = (text: string) => (text.trim() === "" ? 0n : parsePrice(text, decimals));
  const [p, l] = [parse(profit), parse(loss)];
  return (
    <form
      className="triggers"
      onSubmit={(e) => {
        e.preventDefault();
        if (p !== null && l !== null) void props.onSave(p, l);
      }}
    >
      <input
        aria-label="Take-Profit"
        placeholder="TP"
        inputMode="decimal"
        value={profit}
        onChange={(e) => setProfit(e.target.value)}
      />
      <input
        aria-label="Stop-Loss"
        placeholder="SL"
        inputMode="decimal"
        value={loss}
        onChange={(e) => setLoss(e.target.value)}
      />
      <button type="submit" className="ghost" disabled={props.busy || p === null || l === null}>
        Speichern
      </button>
    </form>
  );
}

function Orders({ exchange, orders }: { exchange: Exchange; orders: Exchange["orders"] }) {
  const { status, send, busy } = useSend(exchange.refresh);
  if (orders.length === 0)
    return (
      <>
        <p className="empty">Keine offenen Orders.</p>
        <StatusMessage status={status} />
      </>
    );
  return (
    <>
      <Table head={["Markt", "Art", "Einsatz", "Stop", "Limit", "Kurs", "Aufgegeben", "Aktionen"]}>
        {orders.map((order) => {
          const { state: o } = order;
          const pool = exchange.poolAt(o.pool)!;
          const token = exchange.tokenOf(pool);
          const input = o.isBuy ? SOL : token;
          return (
            <tr key={order.address.toBase58()}>
              <td>
                {token.symbol}/SOL{" "}
                <Direction up={o.isBuy}>{o.isBuy ? "Kauf" : "Verkauf"}</Direction>
              </td>
              <td>{o.stopPrice.isZero() ? "Limit" : "Stop"}</td>
              <td>
                {display(big(o.amountIn), input.decimals)} {input.symbol}
              </td>
              <td>{formatQ64(big(o.stopPrice), token.decimals)}</td>
              <td>{formatQ64(limitPrice(order), token.decimals)}</td>
              <td>{formatQ64(spotPrice(reservesOf(pool)), token.decimals)}</td>
              <td>{new Date(o.createdAt.toNumber() * 1_000).toLocaleString("de-DE")}</td>
              <td className="actions">
                <button
                  type="button"
                  className="ghost"
                  disabled={busy}
                  onClick={() => void send(() => exchange.client.cancelOrder(order, token))}
                >
                  Stornieren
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

function MyTrades({ exchange, trader }: { exchange: Exchange; trader: string }) {
  const load = useCallback(() => fetchTrades({ trader }), [trader]);
  const { data, failed } = useRemote(load, 5_000);
  if (!hasHistory || (failed && !data))
    return <p className="empty">Der Handelsverlauf ist gerade nicht verfügbar.</p>;
  if (!data) return <p className="empty">Lade …</p>;
  if (data.length === 0) return <p className="empty">Noch keine Trades.</p>;
  return (
    <Table head={["Zeit", "Markt", "Art", "Menge", "Preis", "Betrag"]}>
      {data.map((t) => {
        const pool = exchange.pools.find((p) => p.address.toBase58() === t.pool);
        if (!pool) return null;
        const token = exchange.tokenOf(pool);
        return (
          <tr key={t.id}>
            <td>{clock(t.time)}</td>
            <td>
              {token.symbol}/SOL <Direction up={t.isBuy}>{t.isBuy ? "Kauf" : "Verkauf"}</Direction>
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
