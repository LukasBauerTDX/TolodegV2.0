import { EarnView } from "./components/EarnView.tsx";
import { LeverageView } from "./components/LeverageView.tsx";
import { SwapView } from "./components/SwapView.tsx";
import { SpotView } from "./components/Terminal.tsx";
import { Faucet, WalletButton } from "./components/Wallet.tsx";
import { compact, formatPrice } from "./lib/format.ts";
import { priceToNumber, spotPrice } from "./lib/math.ts";
import { remainingToday, reservesOf } from "./lib/moonswap.ts";
import { useRoute } from "./lib/route.ts";
import { useExchange, type Exchange, type ExchangeState } from "./lib/useMoonSwap.ts";

const TABS = { spot: "Spot", swap: "Swap", leverage: "Leverage", earn: "Earn" };
type Tab = keyof typeof TABS;

export function App() {
  const route = useRoute();
  const state = useExchange();
  const info = "info" in state ? state.info : undefined;
  const tabs = (Object.keys(TABS) as Tab[]).filter(
    (t) =>
      (t !== "earn" || state.status !== "widgetOnly") && (t !== "leverage" || info?.perps),
  );
  const exchange = state.status === "ready" ? state.exchange : undefined;
  const board = state.status === "widgetOnly" ? state.board : exchange;
  const tab = tabs.find((t) => t === route[0]) ?? tabs[0]!;
  return (
    <>
      <header>
        <a className="brand" href="#/">
          <img src="/moon.svg" alt="" width={20} height={20} />
          MoonSwap
        </a>
        <nav>
          {tabs.map((t) => (
            <a key={t} href={`#/${t}`} aria-current={t === tab ? "page" : undefined}>
              {TABS[t]}
            </a>
          ))}
        </nav>
        <div className="wallet">
          {info && info.network !== "mainnet" && <span className="network">{info.network}</span>}
          {info?.network === "localnet" && state.status === "ready" && (
            <Faucet onDone={() => void state.exchange.refresh()} />
          )}
          <WalletButton />
        </div>
      </header>
      <main className={board && (tab === "spot" || tab === "leverage") ? "full" : undefined}>
        {state.status === "loading" && <p className="notice">Loading markets…</p>}
        {state.status === "error" && (
          <p className="notice error" role="alert">
            {state.message}
          </p>
        )}
        {board && tab === "spot" && <SpotView board={board} exchange={exchange} route={route} />}
        {board && tab === "swap" && <SwapView board={board} exchange={exchange} />}
        {board && tab === "leverage" && info?.perps && (
          <LeverageView board={board} url={info.perps} route={route} />
        )}
        {exchange && tab === "earn" && <EarnView exchange={exchange} route={route} />}
      </main>
      {info && <StatusBar state={state} />}
    </>
  );
}

function StatusBar({ state }: { state: ExchangeState }) {
  if (state.status !== "ready" && state.status !== "widgetOnly") return null;
  const { widget } = state.info;
  return (
    <footer>
      <span className={widget ? "dot on" : "dot"}>
        {widget ? "Swaps by Jupiter" : "Jupiter only works on mainnet"}
      </span>
      {state.status === "ready" && <MswStatus {...state.exchange} />}
      <span className="end">Not audited</span>
    </footer>
  );
}

function MswStatus({ config, msw, mswPool, rewardVault }: Exchange) {
  const left = remainingToday(config);
  const refunds = Number(left < rewardVault ? left : rewardVault) / 10 ** msw.decimals;
  return (
    <>
      {mswPool && (
        <span>
          MSW{" "}
          <b>{formatPrice(priceToNumber(spotPrice(reservesOf(mswPool)), msw.decimals))} SOL</b>
        </span>
      )}
      <span>
        Fee refunds left today <b>{compact(refunds)} MSW</b>
      </span>
    </>
  );
}
