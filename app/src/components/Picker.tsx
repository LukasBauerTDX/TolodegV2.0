import { useMemo, useRef, useState, type ReactNode } from "react";
import type { ExternalStats, MarketStats } from "../lib/api.ts";
import { compact, formatPrice, percent, usd } from "../lib/format.ts";
import { priceToNumber, spotPrice } from "../lib/math.ts";
import { describeError, reservesOf, type Token } from "../lib/moonswap.ts";
import type { Market } from "../lib/useMoonSwap.ts";

/** A quiet monogram: loading logos from unknown servers would reveal who trades what. */
export function TokenIcon({ token }: { token: Token }) {
  const mint = token.mint.toBytes();
  const hue = ((mint[0]! * 256 + mint[1]!) * 137) % 360;
  return (
    <span className="token-icon" style={{ "--hue": hue } as React.CSSProperties} aria-hidden>
      {token.symbol.slice(0, 1).toUpperCase()}
    </span>
  );
}
const short = (token: Token) => {
  const mint = token.mint.toBase58();
  return `${mint.slice(0, 4)}…${mint.slice(-4)}`;
};
const Chevron = () => (
  <svg className="chevron" viewBox="0 0 10 6" width={10} height={6} aria-hidden>
    <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth={1.5} />
  </svg>
);

/** Button that opens a searchable list. */
function PickerDialog(props: {
  label: string;
  title: string;
  button: ReactNode;
  className?: string;
  children: (search: string, close: () => void) => ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [search, setSearch] = useState("");
  const [isOpen, setOpen] = useState(false);
  const close = () => dialog.current?.close();
  return (
    <>
      <button
        type="button"
        className={`picker ${props.className ?? ""}`}
        aria-label={props.label}
        aria-haspopup="dialog"
        onClick={() => {
          setSearch("");
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        {props.button}
        <Chevron />
      </button>
      <dialog
        ref={dialog}
        className="picker-dialog"
        aria-label={props.title}
        onClose={() => setOpen(false)}
        onClick={(e) => e.target === dialog.current && close()}
      >
        {isOpen && (
          <div>
            <div className="picker-head">
              <h2>{props.title}</h2>
              <button type="button" className="close" aria-label="Close" onClick={close}>
                ×
              </button>
            </div>
            <input
              className="search"
              type="search"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              placeholder="Search by name or address"
              aria-label="Search"
              value={search}
              onChange={(e) => setSearch(e.target.value.trim())}
            />
            {props.children(search, close)}
          </div>
        )}
      </dialog>
    </>
  );
}

const matches = (token: Token, search: string) =>
  [token.symbol, token.name].some((s) => s.toLowerCase().includes(search.toLowerCase())) ||
  token.mint.toBase58() === search;

export function TokenPicker(props: {
  label: string;
  tokens: Token[];
  value: Token;
  onChange: (mint: string) => void;
  /** Offers tokens that are not in the list. */
  onAdd?: (address: string) => Promise<Token>;
}) {
  const { tokens, value, onChange, onAdd } = props;
  const [problem, setProblem] = useState("");
  const add = async (address: string, close: () => void) => {
    setProblem("");
    try {
      const token = await onAdd!(address);
      onChange(token.mint.toBase58());
      close();
    } catch (error) {
      setProblem(describeError(error));
    }
  };
  return (
    <PickerDialog
      label={props.label}
      title="Select token"
      button={
        <>
          <TokenIcon token={value} />
          {value.symbol}
        </>
      }
    >
      {(search, close) => {
        const found = tokens.filter((t) => matches(t, search));
        const isAddress = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(search);
        return (
          <>
            <ul className="options">
              {found.map((t) => (
                <li key={t.mint.toBase58()}>
                  <button
                    type="button"
                    aria-pressed={t === value}
                    onClick={() => {
                      onChange(t.mint.toBase58());
                      close();
                    }}
                  >
                    <TokenIcon token={t} />
                    <span>
                      <strong>{t.symbol}</strong>
                      <small>{t.name}</small>
                    </span>
                    <code>{short(t)}</code>
                  </button>
                </li>
              ))}
            </ul>
            {found.length === 0 && isAddress && onAdd && (
              <div className="add">
                <p>
                  This token is not on the list. Anyone can create a token with any name, so make
                  sure that the address is right.
                </p>
                <button type="button" className="ghost" onClick={() => void add(search, close)}>
                  Use this token
                </button>
                {problem && <p className="notice error">{problem}</p>}
              </div>
            )}
            {found.length === 0 && !(isAddress && onAdd) && (
              <p className="empty">Nothing found{onAdd && ". Paste an address to use any token"}.</p>
            )}
          </>
        );
      }}
    </PickerDialog>
  );
}

export interface MarketNumbers {
  /** SOL per token. */
  price: number | null;
  change: number | null;
  high?: number;
  low?: number;
  volume: string | null;
  liquidity: string | null;
}
export function marketNumbers(
  { token, pool }: Market,
  stats?: Record<string, MarketStats>,
  external?: Record<string, ExternalStats>,
): MarketNumbers {
  const scale = 10 ** (token.decimals - 9);
  if (pool) {
    const reserves = reservesOf(pool);
    const price = priceToNumber(spotPrice(reserves), token.decimals);
    const day = stats?.[pool.address.toBase58()];
    return {
      price,
      change: day ? price / (day.open * scale) - 1 : null,
      high: day && Math.max(day.high * scale, price),
      low: day && Math.min(day.low * scale, price),
      volume: day ? `${compact(day.volume / 1e9)} SOL` : null,
      liquidity: `${compact((Number(reserves.sol) * 2) / 1e9)} SOL`,
    };
  }
  const known = external?.[token.mint.toBase58()];
  return {
    price: known ? known.price * scale : null,
    change: known?.change ?? null,
    volume: known?.volumeUsd ? usd(known.volumeUsd) : null,
    liquidity: known?.liquidityUsd ? usd(known.liquidityUsd) : null,
  };
}

export function Change({ value }: { value: number | null }) {
  if (value === null) return <span className="muted">–</span>;
  const tone = value >= 0 ? "up" : "down";
  return (
    <span className={`change ${tone}`}>
      <i className={`arrow ${tone}`} aria-hidden />
      {percent(value, 2, true)}
    </span>
  );
}

export function MarketPicker(props: {
  markets: Market[];
  value: Market;
  numbersOf: (market: Market) => MarketNumbers;
  onChange: (mint: string) => void;
}) {
  const { markets, value, numbersOf, onChange } = props;
  const byMint = useMemo(() => new Map(markets.map((m) => [m.token.mint.toBase58(), m])), [markets]);
  return (
    <PickerDialog
      label="Select market"
      title="Markets"
      className="market"
      button={
        <>
          <TokenIcon token={value.token} />
          <span>
            <strong>
              {value.token.symbol}
              <span className="muted">/SOL</span>
            </strong>
            <small title={value.token.mint.toBase58()}>{short(value.token)}</small>
          </span>
        </>
      }
    >
      {(search, close) => {
        const found = [...byMint].filter(([, m]) => matches(m.token, search));
        if (found.length === 0) return <p className="empty">Nothing found.</p>;
        return (
          <table className="markets">
            <thead>
              <tr>
                <th>Market</th>
                <th>Price (SOL)</th>
                <th>24h</th>
                <th>Volume</th>
              </tr>
            </thead>
            <tbody>
              {found.map(([mint, market]) => {
                const n = numbersOf(market);
                return (
                  <tr key={mint} aria-selected={market.token === value.token}>
                    <td>
                      <button
                        type="button"
                        onClick={() => {
                          onChange(mint);
                          close();
                        }}
                      >
                        <TokenIcon token={market.token} />
                        <span>
                          <strong>{market.token.symbol}/SOL</strong>
                          <small>{market.pool ? "MoonSwap pool" : "0x"}</small>
                        </span>
                      </button>
                    </td>
                    <td>{n.price ? formatPrice(n.price) : "–"}</td>
                    <td>
                      <Change value={n.change} />
                    </td>
                    <td>{n.volume ?? "–"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        );
      }}
    </PickerDialog>
  );
}
