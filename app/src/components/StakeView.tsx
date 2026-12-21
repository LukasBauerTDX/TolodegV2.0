import { useEffect, useState } from "react";
import { compact, display, editable, percent } from "../lib/format.ts";
import { parseAmount, spotPrice, tokensToLamports } from "../lib/math.ts";
import { big, claimable, reservesOf, stakeRewardRate } from "../lib/moonswap.ts";
import { useBalances, useSend, type Exchange } from "../lib/useMoonSwap.ts";
import { ActionButton, AmountField, Choice, Rows, StatusMessage } from "./ui.tsx";

const YEAR = 31_536_000;

export function StakeView({ exchange }: { exchange: Exchange }) {
  const { client, config, msw, stakePool, stake } = exchange;
  const [mode, setMode] = useState<"stake" | "unstake">("stake");
  const [text, setText] = useState("");
  const { status, send, busy, reset } = useSend(exchange.refresh);
  const claiming = useSend(exchange.refresh);
  const balanceOf = useBalances(client, [msw], exchange.version);
  const [now, setNow] = useState(() => Date.now() / 1_000);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() / 1_000), 1_000);
    return () => clearInterval(timer);
  }, []);
  if (!stakePool) return <p className="notice">Staking has not been started yet.</p>;

  const isStaking = mode === "stake";
  const staked = stake ? big(stake.amount) : 0n;
  const rewards = stake ? claimable(stakePool, stake, now) : 0n;
  const total = big(stakePool.totalStaked);
  const reference = exchange.pools.find((p) => config.referencePool?.equals(p.address));
  const value = reference ? tokensToLamports(total, spotPrice(reservesOf(reference))) : 0n;
  const yearly = stakeRewardRate(stakePool, now) * YEAR;

  const apr = value > 0n ? yearly / Number(value) : null;

  const maximum = isStaking ? balanceOf(msw) : staked;
  const amount = parseAmount(text, msw.decimals);
  const tooMuch = amount !== null && maximum !== undefined && amount > maximum;
  const submit = async () => {
    if (!amount) return;
    const ok = await send((user) =>
      isStaking ? client.stake(user, msw, amount) : client.unstake(user, msw, amount),
    );
    if (ok) setText("");
  };
  return (
    <section className="card">
      <h1>Stake MSW</h1>
      <p className="small">
        Stakers share {percent(config.params.stakerShareBps / 10_000)} of the protocol fees from all
        markets, paid in SOL. You can unstake at any time.
      </p>
      <div className="claim">
        <div>
          <span className="muted">Your rewards</span>
          <strong>{display(rewards, 9)} SOL</strong>
        </div>
        <button
          type="button"
          className="connect"
          disabled={rewards === 0n || claiming.busy}
          onClick={() => void claiming.send((user) => client.unstake(user, msw, 0n))}
        >
          {claiming.busy ? "Confirming…" : "Claim"}
        </button>
      </div>
      <StatusMessage status={claiming.status} />
      <Choice
        label="Action"
        className="tabs"
        options={{ stake: "Stake", unstake: "Unstake" }}
        value={mode}
        onChange={(m) => {
          reset();
          setMode(m);
          setText("");
        }}
      />
      <AmountField
        label={isStaking ? "Amount to stake" : "Amount to unstake"}
        value={text}
        onChange={(value) => {
          reset();
          setText(value);
        }}
        unit="MSW"
        balance={{
          amount: maximum,
          token: msw,
          onMax: () => setText(editable(maximum ?? 0n, msw.decimals)),
        }}
      />
      <Rows
        rows={[
          ["Your stake", `${display(staked, msw.decimals)} MSW`],
          ["Total staked", `${compact(Number(total) / 10 ** msw.decimals)} MSW`],
          ["Current yield p.a.", apr === null ? "–" : apr > 10 ? "> 1 000%" : percent(apr)],
        ]}
      />
      <ActionButton disabled={!amount || tooMuch} busy={busy} onClick={() => void submit()}>
        {tooMuch ? "Not enough MSW" : isStaking ? "Stake" : "Unstake and claim"}
      </ActionButton>
      <StatusMessage status={status} />
      <p className="small">
        The yield depends on trading volume and is not guaranteed. Collected fees are paid out evenly
        over seven days.
      </p>
    </section>
  );
}
