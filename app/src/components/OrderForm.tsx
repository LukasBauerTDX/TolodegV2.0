import { useState, type ReactNode } from "react";
import { compact, display, editable, formatPrice, formatQ64, percent } from "../lib/format.ts";
import {
  lamportsToTokens,
  parseAmount,
  parsePrice,
  priceToNumber,
  quoteExactIn,
  spotPrice,
  tokensToLamports,
  withSlippage,
} from "../lib/math.ts";
import {
  MAX_OPEN_INTEREST_BPS,
  MIN_COLLATERAL,
  SOL,
  big,
  feeBps,
  lendStats,
  reservesOf,
  type Pool,
} from "../lib/moonswap.ts";
import { useBalances, useSend, type Exchange } from "../lib/useMoonSwap.ts";
import {
  ActionButton,
  AmountField,
  Choice,
  FeeRefund,
  NetworkFee,
  Rows,
  StatusMessage,
  spendable,
} from "./ui.tsx";

type Kind = "market" | "limit" | "stop";
const KINDS: Record<Kind, string> = { market: "Markt", limit: "Limit", stop: "Stop" };
const SLIPPAGE = { "10": "0,1 %", "50": "0,5 %", "100": "1 %", "300": "3 %" };
/** A triggered stop may fill this much worse than its stop price unless told otherwise. */
const STOP_TOLERANCE_BPS = 300n;
const BPS = 10_000n;

interface FormProps {
  exchange: Exchange;
  pool: Pool;
}

export function OrderForm(props: FormProps & { price: string; onPrice: (text: string) => void }) {
  const { pool } = props;
  const [mode, setMode] = useState<"spot" | "margin">("spot");
  const canMargin = pool.state.marginEnabled;
  return (
    <section className="panel form" aria-label="Order aufgeben">
      <Choice
        label="Handelsart"
        className="tabs"
        options={{ spot: "Spot", margin: "Margin" }}
        value={mode}
        onChange={setMode}
      />
      {mode === "spot" ? (
        <SpotForm {...props} />
      ) : canMargin ? (
        <MarginForm {...props} />
      ) : (
        <p className="empty">Für diesen Markt ist Margin-Handel nicht freigeschaltet.</p>
      )}
    </section>
  );
}

function SpotForm(props: FormProps & { price: string; onPrice: (text: string) => void }) {
  const { exchange, pool, price: priceText, onPrice } = props;
  const { client, config, msw } = exchange;
  const token = exchange.tokenOf(pool);
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [kind, setKind] = useState<Kind>("market");
  const [text, setText] = useState("");
  const [stopText, setStopText] = useState("");
  const [slippage, setSlippage] = useState<keyof typeof SLIPPAGE>("50");
  const { status, send, busy, reset } = useSend(exchange.refresh);
  const balanceOf = useBalances(client, [SOL, token], exchange.version);

  const isBuy = side === "buy";
  const [input, output] = isBuy ? [SOL, token] : [token, SOL];
  const balance = balanceOf(input);
  const amount = parseAmount(text, input.decimals);
  const spot = spotPrice(reservesOf(pool));
  const quote = amount ? quoteExactIn(isBuy, amount, reservesOf(pool), feeBps(config)) : null;
  const quoted = quote && (isBuy ? quote.token : quote.sol);

  // Limit and stop orders: the worst price the owner accepts, fee included.
  const stop = kind === "stop" ? parsePrice(stopText, token.decimals) : null;
  const limit =
    parsePrice(priceText, token.decimals) ??
    (stop && priceText.trim() === ""
      ? (stop * (isBuy ? BPS + STOP_TOLERANCE_BPS : BPS - STOP_TOLERANCE_BPS)) / BPS
      : null);
  const minimum =
    kind === "market"
      ? quoted && withSlippage(quoted, BigInt(slippage))
      : amount && limit && (isBuy ? lamportsToTokens(amount, limit) : tokensToLamports(amount, limit));

  const impact = quote
    ? Math.abs(
        Number(quote.sol + (isBuy ? -quote.fee : quote.fee)) /
          Number(tokensToLamports(quote.token, spot) || 1n) -
          1,
      )
    : 0;
  const lacking = amount !== null && balance !== undefined && amount > balance;
  const isStop = kind === "stop";
  const executesNow =
    kind === "limit" && minimum ? quoted !== null && quoted >= minimum : false;
  const triggersNow = isStop && stop !== null && (isBuy ? spot >= stop : spot <= stop);
  const ready = amount && minimum && (!isStop || stop) && !lacking && (kind !== "market" || quote);

  const submit = async () => {
    if (!amount || !minimum) return;
    const ok = await send((user) =>
      kind === "market"
        ? client.swap(user, token, isBuy, quote!, BigInt(slippage), config, msw)
        : client.placeOrder(user, token, isBuy, amount, minimum, stop ?? 0n, msw),
    );
    if (ok) setText("");
  };
  const edit = (set: (text: string) => void) => (value: string) => {
    reset();
    set(value);
  };
  const share = (percentage: bigint) => {
    if (balance === undefined) return;
    edit(setText)(editable((spendable(input, balance) * percentage) / 100n, input.decimals));
  };

  let button: ReactNode = `${token.symbol} ${isBuy ? "kaufen" : "verkaufen"}`;
  if (lacking) button = `Nicht genug ${input.symbol}`;
  else if (kind !== "market") button = `${KINDS[kind]}-${isBuy ? "Kauf" : "Verkauf"} aufgeben`;

  return (
    <>
      <Choice
        label="Richtung"
        className="sides"
        options={{ buy: "Kaufen", sell: "Verkaufen" }}
        value={side}
        onChange={(s) => {
          reset();
          setSide(s);
          setText("");
        }}
      />
      <Choice label="Orderart" options={KINDS} value={kind} onChange={setKind} />
      {isStop && (
        <AmountField
          label="Stop-Preis"
          value={stopText}
          onChange={edit(setStopText)}
          placeholder={formatPrice(priceToNumber(spot, token.decimals))}
          unit="SOL"
        />
      )}
      {kind !== "market" && (
        <AmountField
          label={isStop ? "Limit-Preis (optional)" : "Limit-Preis"}
          value={priceText}
          onChange={edit(onPrice)}
          placeholder={formatPrice(priceToNumber(limit ?? spot, token.decimals))}
          unit="SOL"
        />
      )}
      <AmountField
        label={isBuy ? "Einsatz" : "Menge"}
        value={text}
        onChange={edit(setText)}
        unit={input.symbol}
        balance={{ amount: balance, token: input }}
      />
      <Shares disabled={balance === undefined} onPick={share} />
      {kind === "market" && quote && (
        <>
          <Rows
            rows={[
              ["Du erhältst", `${display(quoted!, output.decimals)} ${output.symbol}`],
              ["Mindestens", `${display(minimum!, output.decimals)} ${output.symbol}`],
              impact > 0.03
                ? ["Preiseinfluss", percent(impact), "warn"]
                : ["Preiseinfluss", percent(impact)],
              ["Netzwerkgebühr", <NetworkFee />],
            ]}
          />
          <FeeRefund exchange={exchange} trades={[{ quote, pool }]} />
        </>
      )}
      {kind === "market" && (
        <Choice
          label="Slippage-Toleranz"
          className="labelled"
          options={SLIPPAGE}
          value={slippage}
          onChange={setSlippage}
        />
      )}
      {kind !== "market" && minimum && limit && (
        <Rows
          rows={[
            [
              isBuy ? "Höchstpreis inkl. Gebühr" : "Mindestpreis nach Gebühr",
              `${formatQ64(limit, token.decimals)} SOL`,
            ],
            ["Du erhältst mindestens", `${display(minimum, output.decimals)} ${output.symbol}`],
          ]}
        />
      )}
      {executesNow && (
        <p className="hint">Der Kurs erfüllt dein Limit schon: Die Order wird sofort ausgeführt.</p>
      )}
      {triggersNow && (
        <p className="hint">
          Der Stop-Preis ist bereits erreicht: Die Order wird voraussichtlich sofort ausgelöst.
        </p>
      )}
      <ActionButton
        disabled={!ready}
        busy={busy}
        tone={isBuy ? "up" : "down"}
        onClick={() => void submit()}
      >
        {button}
      </ActionButton>
      <StatusMessage status={status} />
      {kind !== "market" && (
        <p className="hint">
          Der Einsatz liegt bis zur Ausführung im Programm und kommt beim Stornieren zurück.
          Ausgeführt wird immer die ganze Order.
        </p>
      )}
    </>
  );
}

function Shares({ disabled, onPick }: { disabled: boolean; onPick: (percent: bigint) => void }) {
  return (
    <div className="shares">
      {[25n, 50n, 75n, 100n].map((p) => (
        <button key={p} type="button" disabled={disabled} onClick={() => onPick(p)}>
          {p === 100n ? "Max" : `${p} %`}
        </button>
      ))}
    </div>
  );
}

function MarginForm({ exchange, pool }: FormProps) {
  const { client, config, msw } = exchange;
  const token = exchange.tokenOf(pool);
  const { maxLeverage, maintenanceMarginBps } = config.params;
  const [side, setSide] = useState<"long" | "short">("long");
  const [text, setText] = useState("");
  const [leverage, setLeverage] = useState(2);
  const [profitText, setProfitText] = useState("");
  const [lossText, setLossText] = useState("");
  const [slippage, setSlippage] = useState<keyof typeof SLIPPAGE>("50");
  const { status, send, busy, reset } = useSend(exchange.refresh);
  const balanceOf = useBalances(client, [SOL], exchange.version);

  const isLong = side === "long";
  const balance = balanceOf(SOL);
  const collateral = parseAmount(text, 9);
  const reserves = reservesOf(pool);
  const spot = spotPrice(reserves);
  const tenths = BigInt(Math.round(leverage * 10));
  const size = ((collateral ?? 0n) * tenths) / 10n;
  const borrow = isLong ? size - (collateral ?? 0n) : lamportsToTokens(size, spot);
  const quote = quoteExactIn(isLong, isLong ? size : borrow, reserves, feeBps(config));

  // What can still be borrowed: funds of the lenders, and the limit per market.
  const borrowed = isLong ? SOL : token;
  const lendPool = exchange.lendPoolFor(borrowed.mint);
  const cash = lendPool ? big(lendPool.state.cash) : 0n;
  const reserve = isLong ? reserves.sol : reserves.token;
  const used = big(isLong ? pool.state.borrowedSol : pool.state.borrowedToken);
  const quota = (reserve * MAX_OPEN_INTEREST_BPS) / BPS - used;
  const available = quota < cash ? (quota > 0n ? quota : 0n) : cash;

  const margin = BigInt(maintenanceMarginBps);
  let liquidation = 0n;
  let entry = 0n;
  if (quote && collateral) {
    const [sol, tokens] = isLong
      ? [borrow, quote.token]
      : [quote.sol + collateral, borrow];
    liquidation =
      (sol * (1n << 64n) * BPS) / (tokens * (isLong ? BPS - margin : BPS + margin));
    entry = spotPrice({ sol: quote.sol, token: quote.token });
  }

  const profit = parsePrice(profitText, token.decimals);
  const loss = parsePrice(lossText, token.decimals);
  const isWrong = (text: string, price: bigint | null, above: boolean) =>
    text.trim() !== "" && (price === null || (above ? price <= spot : price >= spot));
  const problem = !collateral
    ? null
    : collateral < MIN_COLLATERAL
      ? `Mindestens ${display(MIN_COLLATERAL, 9)} SOL Sicherheit`
      : balance !== undefined && collateral > balance
        ? "Nicht genug SOL"
        : borrow > available
          ? `Nur ${compact(Number(available) / 10 ** borrowed.decimals)} ${borrowed.symbol} leihbar`
          : isWrong(profitText, profit, isLong)
            ? `Take-Profit muss ${isLong ? "über" : "unter"} dem Kurs liegen`
            : isWrong(lossText, loss, !isLong)
              ? `Stop-Loss muss ${isLong ? "unter" : "über"} dem Kurs liegen`
              : null;

  const submit = async () => {
    if (!collateral || !quote) return;
    const minAmountOut = withSlippage(isLong ? quote.token : quote.sol, BigInt(slippage));
    const params = {
      isLong,
      collateral,
      borrow,
      minAmountOut,
      takeProfit: profit ?? 0n,
      stopLoss: loss ?? 0n,
    };
    if (await send((user) => client.openPosition(user, token, params, config, msw))) setText("");
  };
  const edit = (set: (text: string) => void) => (value: string) => {
    reset();
    set(value);
  };

  return (
    <>
      <Choice
        label="Richtung"
        className="sides"
        options={{ long: "Long", short: "Short" }}
        value={side}
        onChange={(s) => {
          reset();
          setSide(s);
        }}
      />
      <AmountField
        label="Sicherheit"
        value={text}
        onChange={edit(setText)}
        unit="SOL"
        balance={{ amount: balance, token: SOL }}
      />
      <Shares
        disabled={balance === undefined}
        onPick={(p) => edit(setText)(editable((spendable(SOL, balance!) * p) / 100n, 9))}
      />
      <label className="slider">
        <span>
          Hebel <strong>{leverage.toLocaleString("de-DE")}×</strong>
        </span>
        <input
          type="range"
          min={1.1}
          max={maxLeverage}
          step={0.1}
          value={leverage}
          onChange={(e) => setLeverage(Number(e.target.value))}
        />
        <span className="ticks" aria-hidden>
          <span>1,1×</span>
          <span>{maxLeverage}×</span>
        </span>
      </label>
      <div className="pair">
        <AmountField
          label="Take-Profit"
          value={profitText}
          onChange={edit(setProfitText)}
          placeholder="optional"
          unit=""
        />
        <AmountField
          label="Stop-Loss"
          value={lossText}
          onChange={edit(setLossText)}
          placeholder="optional"
          unit=""
        />
      </div>
      {quote && collateral ? (
        <>
          <Rows
            rows={[
              ["Positionsgröße", `${display(size, 9)} SOL`],
              ["Einstiegspreis", `≈ ${formatQ64(entry, token.decimals)} SOL`],
              [
                "Liquidation bei",
                `≈ ${formatQ64(liquidation, token.decimals)} SOL (${percent(
                  Number(liquidation) / Number(spot) - 1,
                  1,
                  true,
                )})`,
                "warn",
              ],
              [
                "Leihzins p. a.",
                lendPool ? percent(lendStats(lendPool).borrowRate, 1) : "nicht verfügbar",
              ],
            ]}
          />
          <FeeRefund exchange={exchange} trades={[{ quote, pool }]} />
        </>
      ) : null}
      <Choice
        label="Slippage-Toleranz"
        className="labelled"
        options={SLIPPAGE}
        value={slippage}
        onChange={setSlippage}
      />
      <ActionButton
        disabled={!collateral || !quote || problem !== null}
        busy={busy}
        tone={isLong ? "up" : "down"}
        onClick={() => void submit()}
      >
        {problem ?? `${isLong ? "Long" : "Short"} eröffnen`}
      </ActionButton>
      <StatusMessage status={status} />
      <p className="hint">
        Gehebelter Handel kann deine gesamte Sicherheit aufbrauchen, auch durch Zinsen oder kurze
        Kursausschläge.
      </p>
    </>
  );
}
