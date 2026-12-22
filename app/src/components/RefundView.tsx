import { display, percent } from "../lib/format.ts";
import { big, feeBps, remainingToday } from "../lib/moonswap.ts";
import type { Exchange } from "../lib/useMoonSwap.ts";

export function RefundView({ exchange }: { exchange: Exchange }) {
  const { config, msw, rewardVault, pools } = exchange;
  const left = remainingToday(config);
  const amount = (n: bigint) => `${display(n, msw.decimals)} MSW`;
  const stats = [
    ["Left for today", amount(left < rewardVault ? left : rewardVault)],
    ["Daily limit for everyone", amount(big(config.params.dailyRefundCap))],
    ["Refunded so far", amount(big(config.refundedTotal))],
    ["Reserve", amount(rewardVault)],
  ];
  const markets = pools.filter((p) => p.state.refundsEnabled).map((p) => exchange.tokenOf(p).symbol);
  if (exchange.zeroEx.enabled) markets.push("everything routed through 0x");
  return (
    <section className="card wide">
      <h1>Fees back in MSW</h1>
      <p>
        Every trade costs a {percent(Number(feeBps(config)) / 10_000)} fee in SOL. You get{" "}
        {config.params.refundBps === 10_000
          ? "its full value"
          : `${percent(config.params.refundBps / 10_000)} of its value`}{" "}
        back in MSW within the same transaction.
      </p>
      <dl className="stats">
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p>Markets with refunds: {markets.join(", ") || "none yet"}</p>
      <p className="small">
        Solana's network fee is not included. The refund uses the current MSW price or its average
        over {config.params.priceWindowSecs / 60} minutes, whichever is higher. When the daily limit
        (UTC) or the reserve is used up, trading continues without refunds. MSW has a fixed supply,
        so the reserve is finite.
      </p>
      <p className="small">
        MSW address: <code>{msw.mint.toBase58()}</code>
      </p>
    </section>
  );
}
