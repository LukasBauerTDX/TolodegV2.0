import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { useEffect, useState } from "react";
import { compact, editable, percent } from "../lib/format.ts";
import { parseAmount } from "../lib/math.ts";
import {
  SOL,
  lendStats,
  shareMintAddress,
  sharesToAmount,
  type LendPool,
  type Token,
} from "../lib/moonswap.ts";
import { useBalances, useSend, type Exchange } from "../lib/useMoonSwap.ts";
import {
  ActionButton,
  AmountField,
  Choice,
  Rows,
  StatusMessage,
  spendable,
} from "./ui.tsx";
import { TokenPicker } from "./Picker.tsx";

export function LendView({ exchange }: { exchange: Exchange }) {
  const [mint, setMint] = useState(SOL.mint.toBase58());
  const tokens = exchange.lendPools
    .map((l) => exchange.tokenAt(l.state.mint.toBase58()))
    .filter((t) => t !== undefined);
  const token = tokens.find((t) => t.mint.toBase58() === mint) ?? tokens[0];
  const pool = token && exchange.lendPoolFor(token.mint);
  return (
    <section className="card">
      <h1>Lend</h1>
      <p className="small">
        Your deposit funds the margin positions of others and earns interest. If the price moves
        faster than positions can be liquidated, lenders carry the loss.
      </p>
      {token && pool ? (
        <LendForm
          key={token.mint.toBase58()}
          exchange={exchange}
          token={token}
          pool={pool}
          select={
            <TokenPicker label="Token" tokens={tokens} value={token} onChange={setMint} />
          }
        />
      ) : (
        <p>No token can be lent yet.</p>
      )}
    </section>
  );
}

function LendForm(props: {
  exchange: Exchange;
  token: Token;
  pool: LendPool;
  select: React.ReactNode;
}) {
  const { exchange, token, pool, select } = props;
  const { client } = exchange;
  const [mode, setMode] = useState<"lend" | "withdraw">("lend");
  const [text, setText] = useState("");
  const [supply, setSupply] = useState(0n);
  const { status, send, busy, reset } = useSend(exchange.refresh);
  const shareToken: Token = {
    ...token,
    mint: shareMintAddress(token.mint),
    program: TOKEN_PROGRAM_ID,
  };
  const balanceOf = useBalances(client, [token, shareToken], exchange.version);
  useEffect(() => {
    void client.supply(shareMintAddress(token.mint)).then(setSupply, () => {});
  }, [client, token, exchange.version]);

  const stats = lendStats(pool);
  const shares = balanceOf(shareToken) ?? 0n;
  const lent = sharesToAmount(pool, shares, supply);
  const isLending = mode === "lend";
  const wallet = balanceOf(token);
  const withdrawable = lent < stats.cash ? lent : stats.cash;
  const maximum = isLending
    ? wallet === undefined
      ? undefined
      : spendable(token, wallet)
    : withdrawable;
  const amount = parseAmount(text, token.decimals);
  const tooMuch =
    amount !== null && maximum !== undefined && amount > (isLending ? wallet! : maximum);
  const whole = (n: bigint) => `${compact(Number(n) / 10 ** token.decimals)} ${token.symbol}`;

  const submit = async () => {
    if (!amount) return;
    // Withdrawing everything burns all shares, so that nothing is left by rounding.
    const burn = amount >= lent ? shares : (shares * amount) / lent;
    const ok = await send((user) =>
      isLending ? client.lend(user, token, amount) : client.withdraw(user, token, burn),
    );
    if (ok) setText("");
  };
  return (
    <>
      <Choice
        label="Action"
        className="tabs"
        options={{ lend: "Deposit", withdraw: "Withdraw" }}
        value={mode}
        onChange={(m) => {
          reset();
          setMode(m);
          setText("");
        }}
      />
      <AmountField
        label={isLending ? "Deposit" : "Withdraw"}
        value={text}
        onChange={(value) => {
          reset();
          setText(value);
        }}
        unit={select}
        balance={{
          amount: isLending ? wallet : withdrawable,
          token,
          onMax: () => setText(editable(maximum ?? 0n, token.decimals)),
        }}
      />
      <Rows
        rows={[
          ["Lenders earn p.a.", percent(stats.supplyRate)],
          ["Borrowers pay p.a.", percent(stats.borrowRate)],
          ["Lent out", percent(stats.utilization)],
          ["Total deposits", whole(stats.cash + stats.debt)],
          ["Your deposit", whole(lent)],
        ]}
      />
      <ActionButton disabled={!amount || tooMuch} busy={busy} onClick={() => void submit()}>
        {tooMuch ? "Amount too high" : isLending ? "Deposit" : "Withdraw"}
      </ActionButton>
      <StatusMessage status={status} />
    </>
  );
}
