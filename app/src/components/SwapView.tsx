import { useState } from "react";
import { display, editable, percent } from "../lib/format.ts";
import { parseAmount, quoteExactIn, spotPrice, withSlippage } from "../lib/math.ts";
import { SOL, feeBps, quoteTwoHop, reservesOf, type Token } from "../lib/moonswap.ts";
import { useBalances, useSend, type Exchange } from "../lib/useMoonSwap.ts";
import {
  ActionButton,
  AmountField,
  FeeRefund,
  NetworkFee,
  Rows,
  StatusMessage,
  TokenSelect,
  spendable,
} from "./ui.tsx";

const SLIPPAGE = 50n;

/** Simple exchange of any token for any other. */
export function SwapView({ exchange }: { exchange: Exchange }) {
  const { client, config, pools, tokens, msw } = exchange;
  const [mints, setMints] = useState([SOL.mint.toBase58(), msw.mint.toBase58()]);
  const [text, setText] = useState("");
  const { status, send, busy, reset } = useSend(exchange.refresh);
  const find = (mint: string | undefined) => tokens.find((t) => t.mint.toBase58() === mint);
  const from = find(mints[0]) ?? SOL;
  const to = find(mints[1]) ?? tokens.find((t) => t !== from) ?? SOL;
  const balanceOf = useBalances(client, [from, to], exchange.version);
  const poolOf = (token: Token) => pools.find((p) => p.state.tokenMint.equals(token.mint));

  const amount = parseAmount(text, from.decimals);
  const fee = feeBps(config);
  const [first, second] = [poolOf(from), poolOf(to)];
  let trades: Parameters<typeof FeeRefund>[0]["trades"] = [];
  if (amount && from === SOL && second) {
    const quote = quoteExactIn(true, amount, reservesOf(second), fee);
    if (quote) trades = [{ quote, pool: second }];
  } else if (amount && to === SOL && first) {
    const quote = quoteExactIn(false, amount, reservesOf(first), fee);
    if (quote) trades = [{ quote, pool: first }];
  } else if (amount && first && second && first !== second) {
    const hop = quoteTwoHop(first, second, amount, fee);
    if (hop)
      trades = [
        { quote: hop.first, pool: first },
        { quote: hop.second, pool: second },
      ];
  }
  const last = trades.at(-1)?.quote;
  const output = last && (to === SOL ? last.sol : last.token);
  // Output compared with a tiny trade at the current prices.
  const ideal = trades.reduce((value, { quote, pool }) => {
    const price = Number(spotPrice(reservesOf(pool))) / 2 ** 64;
    return pool === second && to !== SOL
      ? (value * (1 - Number(quote.fee) / Number(quote.sol))) / price
      : value * price * (1 - Number(quote.fee) / Number(quote.sol + quote.fee));
  }, Number(amount ?? 0n));
  const impact = output ? 1 - Number(output) / ideal : 0;

  const balance = balanceOf(from);
  const lacking = amount !== null && balance !== undefined && amount > balance;
  const choose = (side: 0 | 1, mint: string) => {
    reset();
    const other = mints[1 - side];
    const next = [...mints];
    // Choosing the token of the other side swaps the two.
    if (other === mint) next[1 - side] = mints[side]!;
    next[side] = mint;
    setMints(next);
  };
  const submit = async () => {
    if (!amount || !output) return;
    const ok = await send((user) =>
      trades.length === 2
        ? client.swapTwoHop(user, from, to, amount, withSlippage(output, SLIPPAGE), config, msw)
        : client.swap(
            user,
            from === SOL ? to : from,
            from === SOL,
            trades[0]!.quote,
            SLIPPAGE,
            config,
            msw,
          ),
    );
    if (ok) setText("");
  };

  return (
    <section className="card">
      <h1>Tauschen</h1>
      <AmountField
        label="Du gibst"
        value={text}
        onChange={(value) => {
          reset();
          setText(value);
        }}
        unit={
          <TokenSelect label="Token geben" tokens={tokens} value={from} onChange={(m) => choose(0, m)} />
        }
        balance={{
          amount: balance,
          token: from,
          onMax: () => setText(editable(spendable(from, balance!), from.decimals)),
        }}
      />
      <button
        type="button"
        className="flip"
        aria-label="Richtung wechseln"
        onClick={() => choose(0, to.mint.toBase58())}
      >
        ↓
      </button>
      <AmountField
        label="Du erhältst"
        value={output ? display(output, to.decimals) : ""}
        unit={
          <TokenSelect label="Token erhalten" tokens={tokens} value={to} onChange={(m) => choose(1, m)} />
        }
        balance={{ amount: balanceOf(to), token: to }}
      />
      {output && (
        <>
          <Rows
            rows={[
              ["Mindestens", `${display(withSlippage(output, SLIPPAGE), to.decimals)} ${to.symbol}`],
              impact > 0.03
                ? ["Preiseinfluss", percent(impact), "warn"]
                : ["Preiseinfluss", percent(impact)],
              ["Netzwerkgebühr", <NetworkFee />],
            ]}
          />
          <FeeRefund exchange={exchange} trades={trades} />
        </>
      )}
      <ActionButton disabled={!output || lacking} busy={busy} onClick={() => void submit()}>
        {lacking
          ? `Nicht genug ${from.symbol}`
          : amount && !output
            ? "Für diesen Betrag gibt es keinen Pool"
            : "Tauschen"}
      </ActionButton>
      <StatusMessage status={status} />
    </section>
  );
}
