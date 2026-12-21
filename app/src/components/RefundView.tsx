import { display, percent } from "../lib/format.ts";
import { big, feeBps, remainingToday } from "../lib/moonswap.ts";
import type { Exchange } from "../lib/useMoonSwap.ts";

export function RefundView({ exchange }: { exchange: Exchange }) {
  const { config, msw, rewardVault, pools } = exchange;
  const left = remainingToday(config);
  const amount = (n: bigint) => `${display(n, msw.decimals)} MSW`;
  const stats = [
    ["Heute noch verfügbar", amount(left < rewardVault ? left : rewardVault)],
    ["Tageslimit für alle", amount(big(config.params.dailyRefundCap))],
    ["Bisher erstattet", amount(big(config.refundedTotal))],
    ["Vorrat", amount(rewardVault)],
  ];
  const markets = pools.filter((p) => p.state.refundsEnabled).map((p) => exchange.tokenOf(p).symbol);
  return (
    <section className="card wide">
      <h1>Gebühr zurück in MSW</h1>
      <p>
        Jeder Trade kostet {percent(Number(feeBps(config)) / 10_000)} Handelsgebühr in SOL. Den{" "}
        {config.params.refundBps === 10_000
          ? "vollen Gegenwert"
          : `Gegenwert zu ${percent(config.params.refundBps / 10_000)}`}{" "}
        bekommst du in derselben Transaktion in MSW zurück.
      </p>
      <dl className="stats">
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p>Märkte mit Erstattung: {markets.join(", ") || "noch keine"}</p>
      <p className="small">
        Die Netzwerkgebühr von Solana gehört nicht dazu. Umgerechnet wird mit dem aktuellen
        MSW-Kurs oder seinem Durchschnitt über {config.params.priceWindowSecs / 60} Minuten, je
        nachdem, welcher höher ist. Ist das Tageslimit (UTC) oder der Vorrat erschöpft, geht der
        Handel ohne Erstattung weiter. MSW hat eine feste Gesamtmenge, der Vorrat ist also endlich.
      </p>
      <p className="small">
        MSW-Adresse: <code>{msw.mint.toBase58()}</code>
      </p>
    </section>
  );
}
