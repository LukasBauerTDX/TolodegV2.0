import { useWallet } from "@solana/wallet-adapter-react";
import { useEffect, useState } from "react";
import { fetchStats } from "../lib/api.ts";
import { compact, editablePrice, formatPrice, percent } from "../lib/format.ts";
import { priceToNumber, spotPrice } from "../lib/math.ts";
import { SOL, reservesOf, viewPosition } from "../lib/moonswap.ts";
import { go } from "../lib/route.ts";
import { useRemote, type Exchange } from "../lib/useMoonSwap.ts";
import { AccountPanel } from "./AccountPanel.tsx";
import { Chart, type Marker } from "./Chart.tsx";
import { MarketDepth, limitPrice } from "./OrderBook.tsx";
import { OrderForm } from "./OrderForm.tsx";
import { tokenLabel } from "./ui.tsx";

/** Mint of the market shown last, for returning from another page. */
let lastMarket: string | undefined;

export function TradeView({ exchange, route }: { exchange: Exchange; route: string[] }) {
  const { publicKey } = useWallet();
  const { pools, config } = exchange;
  const selected = route[1] ?? lastMarket;
  const [price, setPrice] = useState("");
  const { data: stats } = useRemote(fetchStats, 10_000);

  const traded = pools.filter((p) => !p.state.reserveSol.isZero());
  const pool = traded.find((p) => p.state.tokenMint.toBase58() === selected) ?? traded[0];
  const mint = pool?.state.tokenMint.toBase58();
  useEffect(() => {
    lastMarket = mint;
  }, [mint]);
  if (!pool) return <p className="notice">No markets yet.</p>;
  const token = exchange.tokenOf(pool);
  const address = pool.address.toBase58();
  const reserves = reservesOf(pool);
  const number = (q64: bigint) => priceToNumber(q64, token.decimals);
  const spot = number(spotPrice(reserves));
  const scale = 10 ** (token.decimals - 9);
  const day = stats?.[address];
  const change = day ? spot / (day.open * scale) - 1 : null;

  const markers: Marker[] = [];
  for (const order of exchange.orders) {
    if (!publicKey || !order.state.owner.equals(publicKey)) continue;
    if (!order.state.pool.equals(pool.address)) continue;
    const stop = BigInt(order.state.stopPrice.toString());
    markers.push({
      price: number(stop || limitPrice(order)),
      label: `${stop ? "Stop" : "Limit"} ${order.state.isBuy ? "buy" : "sell"}`,
    });
  }
  for (const position of exchange.positions) {
    if (!position.state.pool.equals(pool.address)) continue;
    const { isLong } = position.state;
    const lend = exchange.lendPoolFor(isLong ? SOL.mint : token.mint);
    if (!lend) continue;
    const view = viewPosition(position, pool, lend, config);
    markers.push(
      { price: number(view.entryPrice), label: isLong ? "Long" : "Short" },
      { price: number(view.liquidationPrice), label: "Liquidation" },
    );
  }

  const facts: [string, string][] = [
    ["24h high", day ? formatPrice(Math.max(day.high * scale, spot)) : "–"],
    ["24h low", day ? formatPrice(Math.min(day.low * scale, spot)) : "–"],
    ["24h volume", day ? `${compact(day.volume / 1e9)} SOL` : "–"],
    ["Liquidity", `${compact((Number(reserves.sol) * 2) / 1e9)} SOL`],
    ["Fee", pool.state.refundsEnabled ? "back in MSW" : "no refund"],
  ];
  return (
    <div className="terminal">
      <section className="panel strip" aria-label="Market">
        <select
          aria-label="Select market"
          value={mint}
          onChange={(e) => {
            go(`trade/${e.target.value}`);
            setPrice("");
          }}
        >
          {traded.map((p) => (
            <option key={p.address.toBase58()} value={p.state.tokenMint.toBase58()}>
              {tokenLabel(exchange.tokenOf(p)).replace(/^\S+/, "$&/SOL")}
            </option>
          ))}
        </select>
        <p className="last">
          <strong>{formatPrice(spot)}</strong> SOL
          {change !== null && (
            <span className={`tag ${change >= 0 ? "up" : "down"}`}>
              <i className={`arrow ${change >= 0 ? "up" : "down"}`} aria-hidden />
              {percent(change, 2, true)}
            </span>
          )}
        </p>
        <dl>
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <Chart pool={address} symbol={token.symbol} decimals={token.decimals} markers={markers} />
      <MarketDepth
        pool={pool}
        token={token}
        orders={exchange.orders}
        onPick={(p) => setPrice(editablePrice(p))}
      />
      {/* A new market starts with an empty form. */}
      <OrderForm key={address} exchange={exchange} pool={pool} price={price} onPrice={setPrice} />
      <AccountPanel exchange={exchange} />
    </div>
  );
}
