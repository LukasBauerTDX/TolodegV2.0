import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { BaseWalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import { useState } from "react";
import { PoolsView } from "./components/PoolsView.tsx";
import { RewardsView } from "./components/RewardsView.tsx";
import { SwapView } from "./components/SwapView.tsx";
import { useMarket } from "./lib/useMoonSwap.ts";

const TABS = { swap: "Tauschen", pools: "Pools", rewards: "Rewards" } as const;
type Tab = keyof typeof TABS;

const LABELS = {
  "change-wallet": "Wallet wechseln",
  connecting: "Verbinden …",
  "copy-address": "Adresse kopieren",
  copied: "Kopiert",
  disconnect: "Trennen",
  "has-wallet": "Verbinden",
  "no-wallet": "Wallet verbinden",
} as const;

export function App({ isLocal }: { isLocal: boolean }) {
  const [tab, setTab] = useState<Tab>("swap");
  const { client, state, refresh } = useMarket();

  return (
    <>
      <header>
        <span className="brand">
          <img src="/moon.svg" alt="" width={26} height={26} />
          MoonSwap
        </span>
        <nav>
          {(Object.keys(TABS) as Tab[]).map((t) => (
            <button
              key={t}
              type="button"
              aria-current={t === tab ? "page" : undefined}
              onClick={() => setTab(t)}
            >
              {TABS[t]}
            </button>
          ))}
        </nav>
        <div className="wallet">
          {isLocal && <Faucet onDone={refresh} />}
          <BaseWalletMultiButton labels={LABELS} />
        </div>
      </header>
      <main>
        {state.status === "loading" && <p className="notice">Lade Pools …</p>}
        {state.status === "error" && (
          <p className="notice error" role="alert">
            {state.message}
          </p>
        )}
        {state.status === "ready" && tab === "swap" && (
          <SwapView client={client} market={state.market} refresh={refresh} />
        )}
        {state.status === "ready" && tab === "pools" && (
          <PoolsView client={client} market={state.market} refresh={refresh} />
        )}
        {state.status === "ready" && tab === "rewards" && <RewardsView market={state.market} />}
      </main>
    </>
  );
}

/** Test SOL, local network only. */
function Faucet({ onDone }: { onDone: () => Promise<void> }) {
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
      await onDone();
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
