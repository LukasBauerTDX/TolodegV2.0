import type { ReactNode } from "react";
import { EarnView } from "./components/EarnView.tsx";
import { SwapView } from "./components/SwapView.tsx";
import { LeverageView, SpotView } from "./components/Terminal.tsx";
import { Faucet, WalletButton } from "./components/Wallet.tsx";
import { compact, formatPrice } from "./lib/format.ts";
import { priceToNumber, spotPrice } from "./lib/math.ts";
import { remainingToday, reservesOf } from "./lib/moonswap.ts";
import { useRoute } from "./lib/route.ts";
import { useExchange, type Exchange } from "./lib/useMoonSwap.ts";

type Page = (props: { exchange: Exchange; route: string[] }) => ReactNode;
const TABS = {
  spot: ["Spot", SpotView],
  swap: ["Swap", SwapView],
  leverage: ["Leverage", LeverageView],
  earn: ["Earn", EarnView],
} as const satisfies Record<string, [string, Page]>;
type Tab = keyof typeof TABS;

const networkOf = (endpoint: string) =>
  /\/\/(localhost|127\.0\.0\.1)[:/]/.test(endpoint)
    ? "Localnet"
    : /devnet/.test(endpoint)
      ? "Devnet"
      : /testnet/.test(endpoint)
        ? "Testnet"
        : null;

export function App({ endpoint }: { endpoint: string }) {
  const route = useRoute();
  const state = useExchange();
  const network = networkOf(endpoint);
  const tab: Tab = Object.hasOwn(TABS, route[0] ?? "") ? (route[0] as Tab) : "spot";
  const View: Page = TABS[tab][1];
  return (
    <>
      <header>
        <a className="brand" href="#/spot">
          <img src="/moon.svg" alt="" width={20} height={20} />
          MoonSwap
        </a>
        <nav>
          {(Object.keys(TABS) as Tab[]).map((t) => (
            <a key={t} href={`#/${t}`} aria-current={t === tab ? "page" : undefined}>
              {TABS[t][0]}
            </a>
          ))}
        </nav>
        <div className="wallet">
          {network && <span className="network">{network}</span>}
          {network === "Localnet" && state.status === "ready" && (
            <Faucet onDone={() => void state.exchange.refresh()} />
          )}
          <WalletButton />
        </div>
      </header>
      <main className={tab === "spot" || tab === "leverage" ? "full" : undefined}>
        {state.status === "loading" && <p className="notice">Loading markets…</p>}
        {state.status === "error" && (
          <p className="notice error" role="alert">
            {state.message}
          </p>
        )}
        {/* The key keeps spot and leverage from sharing a form. */}
        {state.status === "ready" && <View key={tab} exchange={state.exchange} route={route} />}
      </main>
      {state.status === "ready" && <StatusBar exchange={state.exchange} />}
    </>
  );
}

function StatusBar({ exchange }: { exchange: Exchange }) {
  const { config, msw, pools, rewardVault, zeroEx } = exchange;
  const reference = pools.find((p) => config.referencePool?.equals(p.address));
  const left = remainingToday(config);
  const refunds = Number(left < rewardVault ? left : rewardVault) / 10 ** msw.decimals;
  return (
    <footer>
      <span className={zeroEx.enabled ? "dot on" : "dot"}>
        {zeroEx.enabled ? "0x liquidity connected" : "0x not connected: MoonSwap pools only"}
      </span>
      {reference && (
        <span>
          MSW{" "}
          <b>{formatPrice(priceToNumber(spotPrice(reservesOf(reference)), msw.decimals))} SOL</b>
        </span>
      )}
      <span>
        Fee refunds left today <b>{compact(refunds)} MSW</b>
      </span>
      <span className="end">Not audited</span>
    </footer>
  );
}
