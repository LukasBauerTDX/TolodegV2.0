import type { PublicKey } from "@solana/web3.js";
import { useState, type ReactNode } from "react";
import { display, editable, formatPrice, formatQ64 } from "../lib/format.ts";
import {
  lamportsToTokens,
  parseAmount,
  parsePrice,
  priceToNumber,
  tokensToLamports,
} from "../lib/math.ts";
import { SOL, estimateRefund, feeOf, limitFeeBps } from "../lib/moonswap.ts";
import { useBalances, useSend, type Exchange, type Market } from "../lib/useMoonSwap.ts";
import { mswRoute } from "../lib/mswRoute.ts";
import { JupiterWidget } from "./JupiterWidget.tsx";
import {
  ActionButton,
  AmountField,
  Choice,
  FeeRefund,
  RouteSummary,
  Rows,
  SLIPPAGE,
  Shares,
  StatusMessage,
  spendable,
  type Slippage,
} from "./ui.tsx";

type Kind = "market" | "limit" | "stop";
const KINDS: Record<Kind, string> = { market: "Market", limit: "Limit", stop: "Stop" };
/** Stops follow the average price in a pool of MoonSwap; other tokens have none here. */
const WITHOUT_POOL = { market: "Market", limit: "Limit" } as typeof KINDS;
/** A triggered stop may fill this much worse than its stop price unless told otherwise. */
const STOP_TOLERANCE_BPS = 300n;
const BPS = 10_000n;

/** Market, limit and stop orders of a token against SOL. */
export function SpotForm(props: {
  exchange: Exchange;
  market: Market;
  /** Q64.64; null while the price is unknown. */
  spot: bigint | null;
  price: string;
  onPrice: (text: string) => void;
}) {
  const { exchange, market, spot, price: priceText, onPrice } = props;
  const { client, msw } = exchange;
  const { token, pool } = market;
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [kind, setKind] = useState<Kind>("market");
  const [text, setText] = useState("");
  const [stopText, setStopText] = useState("");
  const [slippage, setSlippage] = useState<Slippage>("50");
  const { status, send, busy, reset } = useSend(exchange.refresh);
  const balanceOf = useBalances(client, [SOL, token], exchange.version);

  const isBuy = side === "buy";
  const [input, output] = isBuy ? [SOL, token] : [token, SOL];
  const balance = balanceOf(input);
  const amount = parseAmount(text, input.decimals);
  const route = kind === "market" ? mswRoute(exchange, isBuy, amount, BigInt(slippage)) : null;

  // Limit and stop orders: the worst price the owner accepts, fee included.
  const stop = kind === "stop" ? parsePrice(stopText, token.decimals) : null;
  const limit =
    parsePrice(priceText, token.decimals) ??
    (stop && priceText.trim() === ""
      ? (stop * (isBuy ? BPS + STOP_TOLERANCE_BPS : BPS - STOP_TOLERANCE_BPS)) / BPS
      : null);
  const minimum =
    amount && limit && (isBuy ? lamportsToTokens(amount, limit) : tokensToLamports(amount, limit));
  const bps = limitFeeBps(exchange.config);
  // Of the SOL side; a sale has to yield the minimum after the fee.
  const fee = amount && minimum && feeOf(isBuy ? amount : (minimum * BPS) / (BPS - bps), bps);
  const lacking = amount !== null && balance !== undefined && amount > balance;
  const isStop = kind === "stop";
  const executesNow =
    kind === "limit" && limit !== null && spot !== null && (isBuy ? limit > spot : limit < spot);
  const triggersNow = isStop && stop !== null && spot !== null && (isBuy ? spot >= stop : spot <= stop);
  const ready = !lacking && (kind === "market" ? route : amount && minimum && (!isStop || stop));

  const submit = async () => {
    const build =
      kind === "market"
        ? route?.build
        : (user: PublicKey) =>
            client.placeOrder(user, token, isBuy, amount!, minimum!, stop ?? 0n, msw, Boolean(pool));
    if (build && (await send(build))) setText("");
  };
  const edit = (set: (text: string) => void) => (value: string) => {
    reset();
    set(value);
  };
  const share = (percentage: bigint) => {
    if (balance === undefined) return;
    edit(setText)(editable((spendable(input, balance) * percentage) / 100n, input.decimals));
  };

  const shown = (price: bigint | null) =>
    price ? formatPrice(priceToNumber(price, token.decimals)) : "0";
  let button: ReactNode = `${isBuy ? "Buy" : "Sell"} ${token.symbol}`;
  if (lacking) button = `Not enough ${input.symbol}`;
  else if (kind !== "market") button = `Place ${kind} ${isBuy ? "buy" : "sell"}`;

  const types = (
    <Choice label="Order type" options={pool ? KINDS : WITHOUT_POOL} value={kind} onChange={setKind} />
  );
  if (kind === "market" && !pool)
    return (
      <>
        {types}
        <JupiterWidget
          widget={exchange.widget}
          mint={token.mint.toBase58()}
          isRefunded
          onTrade={() => void exchange.refresh()}
        />
      </>
    );

  return (
    <>
      {types}
      <Choice
        label="Side"
        className="sides"
        options={{ buy: "Buy", sell: "Sell" }}
        value={side}
        onChange={(s) => {
          reset();
          setSide(s);
          setText("");
        }}
      />
      {isStop && (
        <AmountField
          label="Stop price"
          value={stopText}
          onChange={edit(setStopText)}
          placeholder={shown(spot)}
          unit="SOL"
        />
      )}
      {kind !== "market" && (
        <AmountField
          label={isStop ? "Limit price (optional)" : "Limit price"}
          value={priceText}
          onChange={edit(onPrice)}
          placeholder={shown(limit ?? spot)}
          unit="SOL"
        />
      )}
      <AmountField
        label={isBuy ? "Spend" : "Amount"}
        value={text}
        onChange={edit(setText)}
        unit={input.symbol}
        balance={{ amount: balance, token: input }}
      />
      <Shares disabled={balance === undefined} onPick={share} />
      {route && amount && (
        <RouteSummary route={route} from={input} to={output} amount={amount} msw={msw} />
      )}
      {kind === "market" && (
        <Choice
          label="Slippage"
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
              isBuy ? "Highest price incl. fee" : "Lowest price after fee",
              `${formatQ64(limit, token.decimals)} SOL`,
            ],
            ["You receive at least", `${display(minimum, output.decimals)} ${output.symbol}`],
          ]}
        />
      )}
      {kind !== "market" && fee && (
        <FeeRefund fee={fee} bps={bps} refund={estimateRefund(fee, exchange)} msw={msw} />
      )}
      {executesNow && (
        <p className="hint">The price already meets your limit: the order will fill right away.</p>
      )}
      {triggersNow && (
        <p className="hint">
          The stop price is already reached: the order will probably trigger right away.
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
          The amount is held by the program until the order fills, and returned if you cancel.
          Orders always fill completely or not at all
          {pool ? "." : ", as soon as a route through Jupiter offers your price."}
        </p>
      )}
    </>
  );
}
