import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { VersionedTransaction } from "@solana/web3.js";
import { useCallback, useEffect, useMemo, useState } from "react";
import { dateTime, editable, formatPrice, money, percent, usd } from "../lib/format.ts";
import { parseAmount } from "../lib/math.ts";
import { describeError } from "../lib/moonswap.ts";
import {
  ASSETS,
  COLLATERAL,
  MAX_LEVERAGE,
  MIN_LEVERAGE,
  dollars,
  perpsClient,
  type Asset,
  type Collateral,
  type Order,
  type PerpPool,
  type PerpsClient,
  type Position,
  type Side,
} from "../lib/perps.ts";
import { go } from "../lib/route.ts";
import {
  confirm,
  useBalances,
  useRemote,
  type Board,
  type TxStatus,
} from "../lib/useMoonSwap.ts";
import { Direction, Table } from "./AccountPanel.tsx";
import { Chart, type Marker } from "./Chart.tsx";
import { Change } from "./Picker.tsx";
import {
  ActionButton,
  AmountField,
  Choice,
  Rows,
  Shares,
  StatusMessage,
  spendable,
} from "./ui.tsx";

const NAMES = { SOL: "SOL-PERP", BTC: "BTC-PERP", ETH: "ETH-PERP" };

export function LeverageView(props: { board: Board; url: string; route: string[] }) {
  const { board, url, route } = props;
  const asset = (route[1] && route[1] in ASSETS ? route[1] : "SOL") as Asset;
  const perps = useMemo(() => perpsClient(url), [url]);
  const { publicKey } = useWallet();
  const owner = publicKey?.toBase58();
  // Counts trades made here, so that balances and positions reload after one.
  const [version, setVersion] = useState(0);
  const loadPositions = useCallback(
    async () => (owner ? perps.positions(owner) : []),
    [perps, owner, version],
  );
  const { data: positions, failed } = useRemote(loadPositions, 10_000);
  const { data: stats } = useRemote(
    useCallback(() => perps.stats(asset), [perps, asset]),
    5_000,
  );
  const { data: pool } = useRemote(
    useCallback(() => perps.pool(asset), [perps, asset]),
    60_000,
  );
  const send = useSendPerp(perps, () => setVersion((v) => v + 1));
  const markers = (positions ?? [])
    .filter((p) => p.asset === asset)
    .flatMap((p): Marker[] => [
      { price: dollars(p.entryPriceUsd), label: `Entry ${p.side}` },
      { price: dollars(p.liquidationPriceUsd), label: "Liquidation" },
    ]);
  const price = stats && Number(stats.price);

  return (
    <div className="terminal leverage">
      <section className="panel strip" aria-label="Market">
        <Choice
          label="Market"
          options={NAMES}
          value={asset}
          onChange={(a) => go(`leverage/${a}`)}
        />
        <p className="last">
          <strong>{price ? `$${formatPrice(price)}` : "–"}</strong>
          <Change value={stats ? Number(stats.priceChange24H) / 100 : null} />
        </p>
        <dl>
          {(
            [
              ["24h high", stats && `$${formatPrice(Number(stats.priceHigh24H))}`],
              ["24h low", stats && `$${formatPrice(Number(stats.priceLow24H))}`],
              ["24h volume", stats && usd(Number(stats.volume))],
              ["Borrow rate long", pool && hourly(pool, "long")],
              ["Borrow rate short", pool && hourly(pool, "short")],
              ["Source", "Jupiter Perps"],
            ] as const
          ).map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value ?? "–"}</dd>
            </div>
          ))}
        </dl>
      </section>
      <Chart key={asset} market={{ token: ASSETS[asset] }} quote="USD" markers={markers} />
      <aside className="panel form" aria-label="Open position">
        <OpenForm
          key={asset}
          {...{ asset, board, perps, pool, version, send }}
          price={price}
          hasPosition={(side) => !!positions?.some((p) => p.asset === asset && p.side === side)}
        />
      </aside>
      <Account {...{ perps, owner, version, positions, failed, send }} />
    </div>
  );
}

const hourly = (pool: PerpPool, side: Side) =>
  `${pool[side === "long" ? "longBorrowRatePercent" : "shortBorrowRatePercent"]}% / h`;

type Send = ReturnType<typeof useSendPerp>;
/** Lets the wallet sign what Jupiter built, and Jupiter send it. */
function useSendPerp(perps: PerpsClient, onDone: () => void) {
  const { connection } = useConnection();
  const { publicKey, signTransaction } = useWallet();
  const [status, setStatus] = useState<TxStatus & { of?: "open" | "close" }>({ kind: "idle" });
  const run = async (
    action: "open" | "close",
    build: (wallet: string) => ReturnType<PerpsClient["open"]>,
  ) => {
    if (!publicKey) return false;
    setStatus({ kind: "pending", of: action });
    try {
      if (!signTransaction) throw new Error("This wallet cannot sign transactions for Jupiter.");
      const built = await build(publicKey.toBase58());
      if (!built.serializedTxBase64 || !built.txMetadata)
        throw new Error("Jupiter returned no transaction. Please try again.");
      const bytes = Uint8Array.from(atob(built.serializedTxBase64), (c) => c.charCodeAt(0));
      const signed = await signTransaction(VersionedTransaction.deserialize(bytes));
      const { txid } = await perps.execute(
        action === "open" ? "increase-position" : "decrease-position",
        signed.serialize(),
      );
      await confirm(connection, txid, Number(built.txMetadata.lastValidBlockHeight));
      onDone();
      setStatus({ kind: "success", signature: txid, of: action });
      return true;
    } catch (error) {
      setStatus({ kind: "error", message: describeError(error), of: action });
      return false;
    }
  };
  return {
    run,
    busy: status.kind === "pending",
    /** What happened to the last order of this kind. */
    statusOf: (action: "open" | "close"): TxStatus =>
      status.of === action ? status : { kind: "idle" },
    reset: () => setStatus({ kind: "idle" }),
  };
}

function useDebounced<T>(value: T, ms: number) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

const parseUsd = (text: string) => {
  const value = Number(text.trim().replace(",", "."));
  return value > 0 && Number.isFinite(value) ? value : null;
};

function OpenForm(props: {
  asset: Asset;
  board: Board;
  perps: PerpsClient;
  pool?: PerpPool;
  price?: number;
  version: number;
  send: Send;
  hasPosition: (side: Side) => boolean;
}) {
  const { asset, board, perps, pool, price, version, send } = props;
  const [side, setSide] = useState<Side>("long");
  const [input, setInput] = useState<Collateral>("SOL");
  const [text, setText] = useState("");
  const [leverage, setLeverage] = useState(3);
  const [profitText, setProfitText] = useState("");
  const [stopText, setStopText] = useState("");
  const token = COLLATERAL[input];
  const balance = useBalances(board.client, Object.values(COLLATERAL), version)(token);
  const amount = parseAmount(text, token.decimals);
  const [takeProfit, stopLoss] = [parseUsd(profitText), parseUsd(stopText)];
  const isLong = side === "long";

  // The quote follows the form after a short pause, and is renewed while it is shown.
  const key = JSON.stringify([side, input, String(amount ?? 0n), leverage]);
  const settled = useDebounced(key, 350);
  const load = useCallback(async () => {
    const [side, input, amount, leverage] = JSON.parse(settled) as [Side, Collateral, string, number];
    if (amount === "0") return {};
    try {
      return { quote: await perps.quote({ asset, side, input, amount: BigInt(amount), leverage }) };
    } catch (error) {
      return { problem: describeError(error) };
    }
  }, [perps, asset, settled]);
  const { data } = useRemote(load, 5_000);
  const { quote, problem } = (settled === key && data) || {};

  const liquidation = quote && dollars(quote.liquidationPriceUsd);
  const lacking = amount !== null && balance !== undefined && amount > balance;
  let mistake: string | undefined;
  if (price && takeProfit && (isLong ? takeProfit <= price : takeProfit >= price))
    mistake = `Take profit has to be ${isLong ? "above" : "below"} the current price.`;
  else if (price && stopLoss && (isLong ? stopLoss >= price : stopLoss <= price))
    mistake = `Stop loss has to be ${isLong ? "below" : "above"} the current price.`;
  else if (liquidation && stopLoss && (isLong ? stopLoss <= liquidation : stopLoss >= liquidation))
    mistake = "The position would be liquidated before the stop loss is reached.";
  else if ((profitText.trim() && !takeProfit) || (stopText.trim() && !stopLoss))
    mistake = "Enter prices in dollars, such as 62.50.";

  const edit =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      send.reset();
      set(value);
    };
  const submit = async () => {
    const order: Order = {
      asset,
      side,
      input,
      amount: amount!,
      leverage,
      ...(takeProfit && { takeProfit }),
      ...(stopLoss && { stopLoss }),
    };
    if (await send.run("open", (wallet) => perps.open(order, wallet))) {
      setText("");
      setProfitText("");
      setStopText("");
    }
  };

  return (
    <>
      <Choice
        label="Side"
        className="sides"
        options={{ long: "Long", short: "Short" }}
        value={side}
        onChange={edit(setSide)}
      />
      <Choice
        label="Pay with"
        className="labelled"
        options={{ SOL: "SOL", USDC: "USDC" }}
        value={input}
        onChange={edit((value: Collateral) => {
          setInput(value);
          setText("");
        })}
      />
      <AmountField
        label="Collateral"
        value={text}
        onChange={edit(setText)}
        unit={input}
        balance={{ amount: balance, token }}
      />
      <Shares
        disabled={balance === undefined}
        onPick={(p) => edit(setText)(editable((spendable(token, balance!) * p) / 100n, token.decimals))}
      />
      <label className="slider">
        <span>
          Leverage <b>{leverage}x</b>
        </span>
        <input
          type="range"
          min={MIN_LEVERAGE}
          max={MAX_LEVERAGE}
          value={leverage}
          onChange={(e) => edit(setLeverage)(Number(e.target.value))}
        />
      </label>
      <div className="pair">
        <AmountField
          label="Take profit"
          value={profitText}
          onChange={edit(setProfitText)}
          placeholder="Optional"
          unit="USD"
        />
        <AmountField
          label="Stop loss"
          value={stopText}
          onChange={edit(setStopText)}
          placeholder="Optional"
          unit="USD"
        />
      </div>
      {quote && (
        <Rows
          rows={[
            ["Position size", money(dollars(quote.positionSizeUsd))],
            ["Entry price", `$${formatPrice(dollars(quote.averagePriceUsd))}`],
            ["Liquidation price", `$${formatPrice(liquidation!)}`, "warn"],
            ["Opening fee", money(dollars(quote.openFeeUsd) + dollars(quote.priceImpactFeeUsd))],
            ["Borrow fee", pool ? hourly(pool, side) : "–"],
          ]}
        />
      )}
      {(mistake ?? problem) && (
        <p className="notice error" role="alert">
          {mistake ?? problem}
        </p>
      )}
      {props.hasPosition(side) && (
        <p className="hint">
          You already have this position. The order adds to it and changes its liquidation price.
        </p>
      )}
      <ActionButton
        disabled={!quote || lacking || !!mistake}
        busy={send.busy}
        tone={isLong ? "up" : "down"}
        onClick={() => void submit()}
      >
        {lacking ? `Not enough ${input}` : `${isLong ? "Long" : "Short"} ${asset} ${leverage}x`}
      </ActionButton>
      <StatusMessage status={send.statusOf("open")} />
      <p className="hint">
        If the price reaches the liquidation price, you lose the collateral. Borrow fees move that
        price closer over time. Positions are held by Jupiter Perps, which also charges all fees;
        they are not refunded in MSW.
      </p>
    </>
  );
}

function Account(props: {
  perps: PerpsClient;
  owner?: string;
  version: number;
  positions?: Position[];
  failed: boolean;
  send: Send;
}) {
  const { perps, owner, version, positions, failed, send } = props;
  const [view, setView] = useState<"positions" | "history">("positions");
  return (
    <section className="panel account" aria-label="My account">
      <Choice
        label="My account"
        className="tabs"
        options={{
          positions: `Positions (${positions?.length ?? 0})`,
          history: "Leverage history",
        }}
        value={view}
        onChange={setView}
      />
      {!owner ? (
        <p className="empty">Connect your wallet to see your positions.</p>
      ) : view === "history" ? (
        <History perps={perps} owner={owner} version={version} />
      ) : (
        <>
          {!positions ? (
            <p className="empty">{failed ? "Jupiter cannot be reached right now." : "Loading…"}</p>
          ) : positions.length === 0 ? (
            <p className="empty">No open positions.</p>
          ) : (
            <Table
              head={["Market", "Size", "Collateral", "Entry", "Price", "Liquidation", "TP / SL", "Profit after fees", "Actions"]}
            >
              {positions.map((p) => (
                <PositionRow key={p.positionPubkey} position={p} perps={perps} send={send} />
              ))}
            </Table>
          )}
          <StatusMessage status={send.statusOf("close")} />
        </>
      )}
    </section>
  );
}

function PositionRow(props: { position: Position; perps: PerpsClient; send: Send }) {
  const { position: p, perps, send } = props;
  const at = (amount: string) => formatPrice(dollars(amount), dollars(p.entryPriceUsd));
  const trigger = (type: "tp" | "sl") => {
    const found = p.tpslRequests.find((r) => r.requestType === type && r.triggerPriceUsd);
    return found ? at(found.triggerPriceUsd!) : "–";
  };
  const profit = dollars(p.pnlAfterFeesUsd);
  return (
    <tr>
      <td>
        {NAMES[p.asset]}{" "}
        <Direction up={p.side === "long"}>
          {p.side === "long" ? "Long" : "Short"} {Number(p.leverage).toFixed(1)}x
        </Direction>
      </td>
      <td>{money(dollars(p.sizeUsd))}</td>
      <td>{money(dollars(p.collateralUsd))}</td>
      <td>{at(p.entryPriceUsd)}</td>
      <td>{at(p.markPriceUsd)}</td>
      <td>{at(p.liquidationPriceUsd)}</td>
      <td>
        {trigger("tp")} / {trigger("sl")}
      </td>
      <td className={profit >= 0 ? "up" : "down"}>
        {money(profit, true)} ({percent(Number(p.pnlAfterFeesPct) / 100, 1, true)})
      </td>
      <td className="actions">
        <button
          type="button"
          className="ghost"
          disabled={send.busy}
          onClick={() => void send.run("close", () => perps.close(p))}
        >
          Close
        </button>
      </td>
    </tr>
  );
}

const ORDER_TYPES = { Market: "", Trigger: " (TP/SL)", Liquidation: " (liquidated)" };
function History({ perps, owner, version }: { perps: PerpsClient; owner: string; version: number }) {
  const load = useCallback(() => perps.trades(owner), [perps, owner, version]);
  const { data, failed } = useRemote(load, 20_000);
  if (!data)
    return <p className="empty">{failed ? "Jupiter cannot be reached right now." : "Loading…"}</p>;
  if (data.length === 0) return <p className="empty">No leverage trades yet.</p>;
  return (
    <Table head={["Time", "Market", "Action", "Size", "Price", "Fee", "Profit"]}>
      {data.map((t) => (
        <tr key={t.txHash + t.action}>
          <td>{dateTime(t.createdTime)}</td>
          <td>
            {t.positionName}{" "}
            <Direction up={t.side === "long"}>{t.side === "long" ? "Long" : "Short"}</Direction>
          </td>
          <td>
            {t.action === "Increase" ? "Open" : "Close"}
            {ORDER_TYPES[t.orderType]}
          </td>
          <td>{money(Number(t.size))}</td>
          <td>{formatPrice(Number(t.price))}</td>
          <td>{money(Number(t.fee))}</td>
          <td className={t.pnl ? (Number(t.pnl) >= 0 ? "up" : "down") : undefined}>
            {t.pnl ? money(Number(t.pnl), true) : "–"}
          </td>
        </tr>
      ))}
    </Table>
  );
}
