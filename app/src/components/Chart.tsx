import {
  CandlestickSeries,
  ColorType,
  HistogramSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  INTERVALS,
  fetchCandles,
  fetchExternalCandles,
  type Candle,
  type Interval,
} from "../lib/api.ts";
import { compact, formatPrice, percent, priceDigits } from "../lib/format.ts";
import { useRemote, type Market } from "../lib/useMoonSwap.ts";
import { Choice } from "./ui.tsx";

const css = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** The chart library only knows UTC, so shift times to show the local clock. */
const localTime = (seconds: number) =>
  (seconds - new Date(seconds * 1_000).getTimezoneOffset() * 60) as UTCTimestamp;

export interface Marker {
  /** In the currency of the chart, per token. */
  price: number;
  label: string;
}

const OPTIONS = Object.fromEntries(Object.keys(INTERVALS).map((k) => [k, k])) as Record<
  Interval,
  string
>;
/** GeckoTerminal, the source for markets without a pool, has nothing below a minute. */
const { "15s": _, ...rest } = OPTIONS;
const EXTERNAL_OPTIONS = rest as typeof OPTIONS;

export function Chart(props: {
  market: Market;
  markers: Marker[];
  /** Only markets without a pool have prices in USD. */
  quote?: "SOL" | "USD";
}) {
  const { market, markers, quote = "SOL" } = props;
  const { symbol, decimals } = market.token;
  const isExternal = !market.pool;
  const pool = (market.pool?.address ?? market.token.mint).toBase58();
  const [interval, setInterval] = useState<Interval>(market.pool ? "1m" : "15m");
  const [hovered, setHovered] = useState<number | null>(null);
  const element = useRef<HTMLDivElement>(null);
  const chart = useRef<{
    api: IChartApi;
    price: ISeriesApi<"Candlestick">;
    volume: ISeriesApi<"Histogram">;
  }>(null);

  const load = useCallback(async () => {
    const scale = quote === "USD" ? 1 : 10 ** (decimals - 9);
    const candles = await (isExternal
      ? fetchExternalCandles(pool, interval, quote)
      : fetchCandles(pool, interval));
    return candles.map((c) => ({
      ...c,
      open: c.open * scale,
      high: c.high * scale,
      low: c.low * scale,
      close: c.close * scale,
      volume: isExternal ? c.volume : c.volume / 1e9,
    }));
  }, [pool, isExternal, interval, decimals, quote]);
  const { data, failed } = useRemote(load, isExternal ? 20_000 : 3_000);
  const candles = useRef<Candle[]>([]);
  candles.current = data ?? [];

  useEffect(() => {
    const [up, down, card, line] = ["--up", "--down", "--card", "--line"].map(css) as [
      string,
      string,
      string,
      string,
    ];
    const api = createChart(element.current!, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: card },
        textColor: css("--muted"),
        fontFamily: getComputedStyle(document.body).fontFamily,
        fontSize: 11,
        panes: { separatorColor: line },
      },
      grid: { vertLines: { color: css("--grid") }, horzLines: { color: css("--grid") } },
      rightPriceScale: { borderColor: line },
      timeScale: { borderColor: line, timeVisible: true, rightOffset: 4 },
      localization: { locale: "en-US" },
    });
    // Rising candles are hollow, so direction does not depend on colour alone.
    const price = api.addSeries(CandlestickSeries, {
      upColor: card,
      borderUpColor: up,
      wickUpColor: up,
      downColor: down,
      borderDownColor: down,
      wickDownColor: down,
    });
    const volume = api.addSeries(
      HistogramSeries,
      { priceFormat: { type: "custom", formatter: compact }, priceLineVisible: false },
      1,
    );
    api.panes()[1]!.setStretchFactor(0.25);
    api.subscribeCrosshairMove(({ logical }) => setHovered(logical ?? null));
    chart.current = { api, price, volume };
    return () => {
      chart.current = null;
      api.remove();
    };
  }, []);

  // Start with the latest candles in view, then leave zoom and position alone.
  const shown = useRef("");
  useEffect(() => {
    const { api, price, volume } = chart.current!;
    const list = data ?? [];
    const last = list.at(-1)?.close ?? 1;
    price.applyOptions({
      priceFormat: {
        type: "custom",
        minMove: 10 ** -priceDigits(last),
        formatter: (p: number) => formatPrice(p, last),
      },
    });
    api.timeScale().applyOptions({ secondsVisible: INTERVALS[interval] < 60 });
    const [up, down] = [css("--up-soft"), css("--down-soft")];
    price.setData(list.map((c) => ({ ...c, time: localTime(c.time) })));
    volume.setData(
      list.map((c) => ({
        time: localTime(c.time),
        value: c.volume,
        color: c.close >= c.open ? up : down,
      })),
    );
    const key = `${pool} ${interval}`;
    if (list.length > 0 && shown.current !== key) {
      shown.current = key;
      api.timeScale().setVisibleLogicalRange({
        from: list.length - Math.min(list.length + 1, 90),
        to: list.length + 4,
      });
    }
  }, [data, pool, interval]);

  const markerKey = markers.map((m) => m.label + m.price).join();
  useEffect(() => {
    const series = chart.current!.price;
    const lines: IPriceLine[] = markers.map(({ price, label }) =>
      series.createPriceLine({
        price,
        title: label,
        color: css("--muted"),
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
      }),
    );
    return () => {
      if (chart.current) for (const line of lines) series.removePriceLine(line);
    };
  }, [markerKey]);

  const candle = candles.current[hovered ?? -1] ?? candles.current.at(-1);
  const change = candle ? candle.close / candle.open - 1 : 0;
  const message =
    failed && !data
      ? "Price history is unavailable right now. Trading still works."
      : data?.length === 0
        ? "No trades in this market yet."
        : data
          ? null
          : "Loading price history…";

  return (
    <section className="panel chart" aria-label={`Price chart ${symbol}/${quote}`}>
      <div className="chart-head">
        <Choice
          label="Interval"
          options={isExternal ? EXTERNAL_OPTIONS : OPTIONS}
          value={interval}
          onChange={setInterval}
        />
        {candle && (
          <p className="ohlc">
            {(
              [
                ["O", candle.open],
                ["H", candle.high],
                ["L", candle.low],
                ["C", candle.close],
              ] as const
            ).map(([name, value]) => (
              <span key={name}>
                {name} <b>{formatPrice(value, candle.close)}</b>
              </span>
            ))}
            <span>
              <b>{percent(change, 2, true)}</b>
            </span>
            <span>
              Vol. <b>{compact(candle.volume)}{isExternal ? "" : " SOL"}</b>
            </span>
          </p>
        )}
      </div>
      <div className="chart-body">
        <div ref={element} className="chart-canvas" />
        {message && <p className="chart-message">{message}</p>}
      </div>
      {isExternal && (
        <p className="source">
          Chart data by{" "}
          <a href="https://www.geckoterminal.com" target="_blank" rel="noreferrer">
            GeckoTerminal
          </a>
        </p>
      )}
    </section>
  );
}
