import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import type { ReactNode } from "react";
import { formatAmount } from "../lib/math.ts";
import type { Token } from "../lib/moonswap.ts";
import type { TxStatus } from "../lib/useMoonSwap.ts";

const number = new Intl.NumberFormat("de-DE", { maximumSignificantDigits: 6 });
/** Rounded for reading. Groups with thin spaces: "1.000" would be ambiguous next to inputs. */
export const display = (amount: bigint, decimals: number) =>
  number
    .formatToParts(Number(formatAmount(amount, decimals)))
    .map((p) => (p.type === "group" ? "\u202f" : p.value))
    .join("");
/** Exact value with decimal comma, ready to be put into an input. */
export const editable = (amount: bigint, decimals: number, maxFraction?: number) =>
  formatAmount(amount, decimals, maxFraction).replace(".", ",");
export const percent = (share: number) =>
  share.toLocaleString("de-DE", { style: "percent", maximumFractionDigits: 2 });

export function AmountField(props: {
  label: string;
  value: string;
  onChange?: (value: string) => void;
  token: ReactNode;
  balance?: { amount: bigint; decimals: number; onMax?: () => void };
}) {
  const { label, value, onChange, token, balance } = props;
  return (
    <div className="field">
      <div className="field-row small">
        <span>{label}</span>
        {balance && (
          <span>
            Guthaben: {display(balance.amount, balance.decimals)}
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
          placeholder="0"
          value={value}
          readOnly={!onChange}
          onChange={(e) => onChange?.(e.target.value)}
        />
        {token}
      </div>
    </div>
  );
}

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
      {props.tokens.map((t) => {
        const mint = t.mint.toBase58();
        // Anyone can create a token called "USDC", so the address is always visible.
        const hint = t.symbol === "SOL" || t.symbol === t.name ? "" : ` · ${mint.slice(0, 4)}…`;
        return (
          <option key={mint} value={mint}>
            {t.symbol + hint}
          </option>
        );
      })}
    </select>
  );
}

/** Asks to connect a wallet first, then performs the action. */
export function ActionButton(props: {
  disabled: boolean;
  busy: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  const { publicKey } = useWallet();
  const { setVisible } = useWalletModal();
  if (!publicKey) {
    return (
      <button type="button" className="primary" onClick={() => setVisible(true)}>
        Wallet verbinden
      </button>
    );
  }
  return (
    <button
      type="button"
      className="primary"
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
