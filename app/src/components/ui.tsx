import { useWallet } from "@solana/wallet-adapter-react";
import type { ReactNode } from "react";
import { display } from "../lib/format.ts";
import type { Quote } from "../lib/math.ts";
import {
  NETWORK_FEE_LAMPORTS,
  SOL,
  estimateRefund,
  type Pool,
  type Token,
} from "../lib/moonswap.ts";
import type { Exchange, TxStatus } from "../lib/useMoonSwap.ts";
import { useWalletPicker } from "./Wallet.tsx";

/** Stays in the wallet for network fees and account deposits when "Max" is used on SOL. */
export const SOL_RESERVE = 20_000_000n;
export const spendable = (token: Token, balance: bigint) =>
  token.mint.equals(SOL.mint) ? (balance > SOL_RESERVE ? balance - SOL_RESERVE : 0n) : balance;

export function AmountField(props: {
  label: string;
  value: string;
  onChange?: (value: string) => void;
  unit: ReactNode;
  balance?: { amount: bigint | undefined; token: Token; onMax?: () => void };
  placeholder?: string;
}) {
  const { label, value, onChange, unit, balance, placeholder = "0" } = props;
  return (
    <div className="field">
      <div className="field-row small">
        <span>{label}</span>
        {balance?.amount !== undefined && (
          <span>
            {display(balance.amount, balance.token.decimals)} verfügbar
            {balance.onMax && (
              <button type="button" className="link" onClick={balance.onMax}>
                Max
              </button>
            )}
          </span>
        )}
      </div>
      <div className="field-row">
        <input
          aria-label={label}
          inputMode="decimal"
          autoComplete="off"
          placeholder={placeholder}
          value={value}
          readOnly={!onChange}
          onChange={(e) => onChange?.(e.target.value)}
        />
        {typeof unit === "string" ? <span className="unit">{unit}</span> : unit}
      </div>
    </div>
  );
}

/** Anyone can create a token called "USDC", so the address is always visible. */
export const tokenLabel = (token: Token) =>
  token.symbol === "SOL" || token.symbol === token.name
    ? token.symbol
    : `${token.symbol} · ${token.mint.toBase58().slice(0, 4)}…`;

export function TokenSelect(props: {
  label: string;
  tokens: Token[];
  value: Token;
  onChange: (mint: string) => void;
}) {
  return (
    <select
      aria-label={props.label}
      value={props.value.mint.toBase58()}
      onChange={(e) => props.onChange(e.target.value)}
    >
      {props.tokens.map((t) => (
        <option key={t.mint.toBase58()} value={t.mint.toBase58()}>
          {tokenLabel(t)}
        </option>
      ))}
    </select>
  );
}

/** Row of mutually exclusive options. */
export function Choice<T extends string>(props: {
  label: string;
  options: Record<T, string>;
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div className={`choice ${props.className ?? ""}`} role="group" aria-label={props.label}>
      {(Object.keys(props.options) as T[]).map((key) => (
        <button
          key={key}
          type="button"
          data-value={key}
          aria-pressed={key === props.value}
          onClick={() => props.onChange(key)}
        >
          {props.options[key]}
        </button>
      ))}
    </div>
  );
}

/** Asks to connect a wallet first, then performs the action. */
export function ActionButton(props: {
  disabled: boolean;
  busy: boolean;
  onClick: () => void;
  children: ReactNode;
  tone?: "up" | "down";
}) {
  const { publicKey } = useWallet();
  const pickWallet = useWalletPicker();
  if (!publicKey) {
    return (
      <button type="button" className="primary" onClick={pickWallet}>
        Wallet verbinden
      </button>
    );
  }
  return (
    <button
      type="button"
      className={`primary ${props.tone ?? ""}`}
      disabled={props.disabled || props.busy}
      onClick={props.onClick}
    >
      {props.busy ? "Wird bestätigt …" : props.children}
    </button>
  );
}

export function StatusMessage({ status }: { status: TxStatus }) {
  if (status.kind === "error")
    return (
      <p className="notice error" role="alert">
        {status.message}
      </p>
    );
  if (status.kind === "success")
    return (
      <p className="notice success" role="status">
        Bestätigt · <code>{status.signature.slice(0, 12)}…</code>
      </p>
    );
  return null;
}

export function Rows({ rows }: { rows: ([string, ReactNode] | [string, ReactNode, "warn"])[] }) {
  return (
    <dl>
      {rows.map(([label, value, tone]) => (
        <div key={label} className={tone}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The fee is paid in SOL and comes back in MSW. */
export function FeeRefund(props: {
  exchange: Exchange;
  /** Trades with the pool they happen in. */
  trades: { quote: Quote; pool: Pool }[];
}) {
  const { pools, config, rewardVault, msw } = props.exchange;
  const fee = props.trades.reduce((sum, t) => sum + t.quote.fee, 0n);
  const refund = props.trades.reduce(
    (sum, t) => sum + estimateRefund(t.quote.fee, t.pool, pools, config, rewardVault),
    0n,
  );
  return (
    <div className="refund">
      <div>
        <span>Handelsgebühr</span>
        <span>{display(fee, 9)} SOL</span>
      </div>
      <div>
        <span>Erstattung</span>
        <strong>{refund > 0n ? `≈ ${display(refund, msw.decimals)} MSW` : "keine"}</strong>
      </div>
    </div>
  );
}

export const NetworkFee = () => <>≈ {display(NETWORK_FEE_LAMPORTS, 9)} SOL</>;
