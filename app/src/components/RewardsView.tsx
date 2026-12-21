import { remainingToday } from "../lib/moonswap.ts";
import type { Market } from "../lib/useMoonSwap.ts";
import { display, percent } from "./ui.tsx";

export function RewardsView({ market }: { market: Market }) {
  const { config, msw, rewardVault } = market;
  const { params } = config;
  const cap = BigInt(params.dailyRewardCap.toString());
  const left = remainingToday(config);
  const amount = (n: bigint) => `${display(n, msw.decimals)} MSW`;
  const stats = [
    ["Heute noch verfügbar", amount(left < rewardVault ? left : rewardVault)],
    ["Tageslimit für alle", amount(cap)],
    ["Bisher ausgezahlt", amount(BigInt(config.rewardsTotal.toString()))],
    ["Reward-Vorrat", amount(rewardVault)],
  ];
  return (
    <section className="card wide">
      <h1>MSW-Rewards</h1>
      <p>
        Bei jedem Tausch in einem freigeschalteten Pool erhältst du{" "}
        <strong>{percent(params.rewardBps / 10_000)} deines Ordervolumens</strong> und die{" "}
        <strong>Netzwerkgebühr</strong> in MSW zurück, direkt in derselben Transaktion.
      </p>
      <dl className="stats">
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p className="small">
        Der MSW-Kurs ist ein Durchschnitt über {params.twapWindowSecs.toNumber() / 60} min. Ist das
        Tageslimit (UTC) oder der Vorrat erschöpft, funktioniert der Tausch weiter, aber ohne
        Reward. MSW hat eine feste Gesamtmenge, der Vorrat ist also endlich.
      </p>
      <p className="small">
        MSW-Adresse: <code>{msw.mint.toBase58()}</code>
      </p>
    </section>
  );
}
