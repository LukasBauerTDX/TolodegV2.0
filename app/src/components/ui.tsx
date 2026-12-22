import { useWallet } from "@solana/wallet-adapter-react";
import type { ReactNode } from "react";
import { display, percent, significant } from "../lib/format.ts";
import { SOL, type Token } from "../lib/moonswap.ts";
import type { TxStatus } from "../lib/useMoonSwap.ts";
import type { Route } from "../lib/useRoute.ts";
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
            {display(balance.amount, balance.token.decimals)} available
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

/** Parts of the balance. */
export function Shares({ disabled, onPick }: { disabled: boolean; onPick: (percent: bigint) => void }) {
  return (
    <div className="shares">
      {[25n, 50n, 75n, 100n].map((p) => (
        <button key={p} type="button" disabled={disabled} onClick={() => onPick(p)}>
          {p === 100n ? "Max" : `${p}%`}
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
        Connect wallet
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
      {props.busy ? "Confirming…" : props.children}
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
        Confirmed · <code>{status.signature.slice(0, 12)}…</code>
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
export function FeeRefund(props: { fee: bigint; refund: bigint; msw: Token }) {
  const { fee, refund, msw } = props;
  return (
    <div className="refund">
      <div>
        <span>Trading fee</span>
        <span>{display(fee, 9)} SOL</span>
      </div>
      <div>
        <span>Refund</span>
        <strong>{refund > 0n ? `≈ ${display(refund, msw.decimals)} MSW` : "none"}</strong>
      </div>
    </div>
  );
}

export const SLIPPAGE = { "10": "0.1%", "50": "0.5%", "100": "1%", "300": "3%" };
export type Slippage = keyof typeof SLIPPAGE;

/** Everything worth knowing about a route before accepting it. */
export function RouteSummary(props: {
  route: Route;
  from: Token;
  to: Token;
  amount: bigint;
  msw: Token;
  /** The form already shows what arrives. */
  hideOutput?: boolean;
}) {
  const { route, from, to, amount, msw } = props;
  const rate = (Number(route.output) / Number(amount)) * 10 ** (from.decimals - to.decimals);
  const rows: Parameters<typeof Rows>[0]["rows"] = [
    ["At least", `${display(route.minimum, to.decimals)} ${to.symbol}`],
    ["Rate after fee", `1 ${from.symbol} = ${significant(rate)} ${to.symbol}`],
  ];
  if (!props.hideOutput)
    rows.unshift(["You receive", `${display(route.output, to.decimals)} ${to.symbol}`]);
  if (route.impact !== null) {
    const impact = percent(Math.abs(route.impact));
    rows.push(route.impact > 0.03 ? ["Price impact", impact, "warn"] : ["Price impact", impact]);
  }
  rows.push(
    ["Route", route.source === "0x" ? "0x aggregator" : "MoonSwap pool"],
    ["Network fee", `≈ ${display(route.networkFee, 9)} SOL`],
  );
  return (
    <>
      <Rows rows={rows} />
      <FeeRefund fee={route.fee} refund={route.refund} msw={msw} />
      {route.feeOnTop && <p className="hint">The trading fee is taken from your SOL balance.</p>}
    </>
  );
}
