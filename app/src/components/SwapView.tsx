import { useState } from "react";
import { display, editable } from "../lib/format.ts";
import { parseAmount } from "../lib/math.ts";
import { SOL } from "../lib/moonswap.ts";
import { useBalances, useSend, type Exchange } from "../lib/useMoonSwap.ts";
import { useRoute } from "../lib/useRoute.ts";
import { TokenPicker } from "./Picker.tsx";
import {
  ActionButton,
  AmountField,
  Choice,
  RouteSummary,
  SLIPPAGE,
  StatusMessage,
  spendable,
  type Slippage,
} from "./ui.tsx";

/** Simple exchange of any token for any other. */
export function SwapView({ exchange }: { exchange: Exchange }) {
  const { client, tokens, msw, addToken, zeroEx } = exchange;
  const [mints, setMints] = useState([SOL.mint.toBase58(), msw.mint.toBase58()]);
  const [text, setText] = useState("");
  const [slippage, setSlippage] = useState<Slippage>("50");
  const { status, send, busy, reset } = useSend(exchange.refresh);
  const find = (mint: string | undefined) => tokens.find((t) => t.mint.toBase58() === mint);
  const from = find(mints[0]) ?? SOL;
  const to = find(mints[1]) ?? tokens.find((t) => t !== from) ?? SOL;
  const balanceOf = useBalances(client, [from, to, SOL], exchange.version);

  const amount = parseAmount(text, from.decimals);
  const { route, loading, error } = useRoute({
    exchange,
    from,
    to,
    amount,
    slippageBps: BigInt(slippage),
  });
  const balance = balanceOf(from);
  const lacking = amount !== null && balance !== undefined && amount > balance;
  const solLeft = balanceOf(SOL);
  const lacksFee = Boolean(route?.feeOnTop && solLeft !== undefined && route.fee > solLeft);
  const choose = (side: 0 | 1, mint: string) => {
    reset();
    const shown = [from.mint.toBase58(), to.mint.toBase58()];
    const next = [...shown];
    // Choosing the token of the other side swaps the two.
    if (shown[1 - side] === mint) next[1 - side] = shown[side]!;
    next[side] = mint;
    setMints(next);
  };
  const submit = async () => {
    if (route && (await send(route.build))) setText("");
  };
  const picker = (side: 0 | 1) => (
    <TokenPicker
      label={side === 0 ? "Token to pay" : "Token to receive"}
      tokens={tokens}
      value={side === 0 ? from : to}
      onChange={(mint) => choose(side, mint)}
      onAdd={zeroEx.enabled ? addToken : undefined}
    />
  );

  return (
    <section className="card swap">
      <div className="card-head">
        <h1>Swap</h1>
        <Choice
          label="Slippage tolerance"
          className="inline"
          options={SLIPPAGE}
          value={slippage}
          onChange={setSlippage}
        />
      </div>
      <AmountField
        label="You pay"
        value={text}
        onChange={(value) => {
          reset();
          setText(value);
        }}
        unit={picker(0)}
        balance={{
          amount: balance,
          token: from,
          onMax: () => setText(editable(spendable(from, balance!), from.decimals)),
        }}
      />
      <button
        type="button"
        className="flip"
        aria-label="Switch direction"
        onClick={() => choose(0, to.mint.toBase58())}
      >
        <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden>
          <path
            d="M5 2v11M2 10l3 3 3-3M11 14V3M8 6l3-3 3 3"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.5}
          />
        </svg>
      </button>
      <AmountField
        label="You receive"
        value={route ? display(route.output, to.decimals) : ""}
        placeholder={loading ? "…" : "0"}
        unit={picker(1)}
        balance={{ amount: balanceOf(to), token: to }}
      />
      {route && amount && (
        <RouteSummary route={route} from={from} to={to} amount={amount} msw={msw} hideOutput />
      )}
      <ActionButton
        disabled={!route || lacking || lacksFee}
        busy={busy}
        onClick={() => void submit()}
      >
        {lacking
          ? `Not enough ${from.symbol}`
          : lacksFee
            ? "Not enough SOL for the fee"
            : loading && !route
              ? "Finding the best route…"
              : amount && !route
                ? "No route for this amount"
                : "Swap"}
      </ActionButton>
      {error && <p className="notice error">{error}</p>}
      <StatusMessage status={status} />
    </section>
  );
}
