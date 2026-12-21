import { WalletReadyState } from "@solana/wallet-adapter-base";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

const PickerContext = createContext<() => void>(() => {});
/** Opens the wallet selection. */
export const useWalletPicker = () => useContext(PickerContext);

const isMobile = () => /Android|iPhone|iPad/i.test(navigator.userAgent);
/** Opens this page inside the browser of the Phantom app. */
const phantomLink = () => {
  const [page, origin] = [location.href, location.origin].map(encodeURIComponent);
  return `https://phantom.app/ul/browse/${page}?ref=${origin}`;
};

export function WalletPicker({ children }: { children: ReactNode }) {
  const { wallets, select, connected } = useWallet();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (connected) dialog.current?.close();
  }, [connected]);
  const available = wallets.filter(
    ({ readyState }) =>
      readyState === WalletReadyState.Installed || readyState === WalletReadyState.Loadable,
  );
  return (
    <PickerContext value={() => dialog.current?.showModal()}>
      {children}
      <dialog
        ref={dialog}
        aria-labelledby="wallet-title"
        onClick={(e) => e.target === dialog.current && dialog.current.close()}
      >
        <div className="dialog">
          <h2 id="wallet-title">Wallet verbinden</h2>
          {available.length > 0 ? (
            <ul className="wallets">
              {available.map(({ adapter }) => (
                <li key={adapter.name}>
                  <button
                    type="button"
                    onClick={() => {
                      select(adapter.name);
                      dialog.current?.close();
                    }}
                  >
                    <img src={adapter.icon} alt="" width={28} height={28} />
                    {adapter.name}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <>
              <p>
                In diesem Browser wurde keine Solana-Wallet gefunden. MoonSwap verwahrt kein
                Guthaben und braucht deshalb eine eigene Wallet von dir.
              </p>
              <ul className="wallets">
                {isMobile() && (
                  <li>
                    <a href={phantomLink()}>In der Phantom-App öffnen</a>
                  </li>
                )}
                <li>
                  <a href="https://phantom.com/download" target="_blank" rel="noreferrer">
                    Phantom installieren
                  </a>
                </li>
                <li>
                  <a href="https://solflare.com/download" target="_blank" rel="noreferrer">
                    Solflare installieren
                  </a>
                </li>
              </ul>
            </>
          )}
          <button type="button" className="ghost" onClick={() => dialog.current?.close()}>
            Schließen
          </button>
        </div>
      </dialog>
    </PickerContext>
  );
}

export function WalletButton() {
  const { publicKey, wallet, connecting, disconnect } = useWallet();
  const open = useWalletPicker();
  const [copied, setCopied] = useState(false);
  if (!publicKey)
    return (
      <button type="button" className="connect" disabled={connecting} onClick={open}>
        {connecting ? "Verbinden …" : "Wallet verbinden"}
      </button>
    );
  const address = publicKey.toBase58();
  const copy = async () => {
    await navigator.clipboard.writeText(address);
    setCopied(true);
    setTimeout(() => setCopied(false), 1_500);
  };
  return (
    <details className="menu">
      <summary>
        {wallet && <img src={wallet.adapter.icon} alt="" width={18} height={18} />}
        {address.slice(0, 4)}…{address.slice(-4)}
      </summary>
      <div>
        <button type="button" onClick={() => void copy()}>
          {copied ? "Kopiert" : "Adresse kopieren"}
        </button>
        <button type="button" onClick={open}>
          Wallet wechseln
        </button>
        <button type="button" onClick={() => void disconnect()}>
          Trennen
        </button>
      </div>
    </details>
  );
}

/** Test SOL, local network only. */
export function Faucet({ onDone }: { onDone: () => void }) {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const [busy, setBusy] = useState(false);
  if (!publicKey) return null;
  const airdrop = async () => {
    setBusy(true);
    try {
      const signature = await connection.requestAirdrop(publicKey, 100 * LAMPORTS_PER_SOL);
      const latest = await connection.getLatestBlockhash();
      await connection.confirmTransaction({ signature, ...latest });
      onDone();
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="ghost" disabled={busy} onClick={() => void airdrop()}>
      +100 Test-SOL
    </button>
  );
}
