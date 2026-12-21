import { useState } from "react";
import { LendView } from "./components/LendView.tsx";
import { PoolsView } from "./components/PoolsView.tsx";
import { RefundView } from "./components/RefundView.tsx";
import { SwapView } from "./components/SwapView.tsx";
import { TradeView } from "./components/TradeView.tsx";
import { Faucet, WalletButton } from "./components/Wallet.tsx";
import { useExchange, type Exchange } from "./lib/useMoonSwap.ts";

const TABS = {
  trade: ["Handel", TradeView],
  swap: ["Tauschen", SwapView],
  pools: ["Pools", PoolsView],
  lend: ["Verleihen", LendView],
  refund: ["Erstattung", RefundView],
} as const satisfies Record<string, [string, (props: { exchange: Exchange }) => React.ReactNode]>;
type Tab = keyof typeof TABS;

export function App({ isLocal }: { isLocal: boolean }) {
  const [tab, setTab] = useState<Tab>("trade");
  const state = useExchange();
  const View = TABS[tab][1];
  return (
    <>
      <header>
        <span className="brand">
          <img src="/moon.svg" alt="" width={22} height={22} />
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
              {TABS[t][0]}
            </button>
          ))}
        </nav>
        <div className="wallet">
          {isLocal && state.status === "ready" && (
            <Faucet onDone={() => void state.exchange.refresh()} />
          )}
          <WalletButton />
        </div>
      </header>
      <main className={tab === "trade" ? "full" : undefined}>
        {state.status === "loading" && <p className="notice">Lade Märkte …</p>}
        {state.status === "error" && (
          <p className="notice error" role="alert">
            {state.message}
          </p>
        )}
        {state.status === "ready" && <View exchange={state.exchange} />}
      </main>
    </>
  );
}
