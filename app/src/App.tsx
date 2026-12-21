import type { ReactNode } from "react";
import { EarnView } from "./components/EarnView.tsx";
import { SocialView } from "./components/SocialView.tsx";
import { SwapView } from "./components/SwapView.tsx";
import { TradeView } from "./components/TradeView.tsx";
import { Faucet, WalletButton } from "./components/Wallet.tsx";
import { useRoute } from "./lib/route.ts";
import { useExchange, type Exchange } from "./lib/useMoonSwap.ts";
import { useSocial } from "./lib/useSocial.tsx";

type Page = (props: { exchange: Exchange; route: string[] }) => ReactNode;
const TABS = {
  trade: ["Trade", TradeView],
  swap: ["Swap", SwapView],
  earn: ["Staking & Earn", EarnView],
  social: ["Social", SocialView],
} as const satisfies Record<string, [string, Page]>;
type Tab = keyof typeof TABS;
const SOCIAL_PAGES = ["u", "post", "notifications"];

export function App({ isLocal }: { isLocal: boolean }) {
  const route = useRoute();
  const state = useExchange();
  const { me } = useSocial();
  const page = route[0] ?? "";
  const tab: Tab = Object.hasOwn(TABS, page) ? (page as Tab) : SOCIAL_PAGES.includes(page) ? "social" : "trade";
  const View: Page = TABS[tab][1];
  return (
    <>
      <header>
        <a className="brand" href="#/trade">
          <img src="/moon.svg" alt="" width={22} height={22} />
          MoonSwap
        </a>
        <nav>
          {(Object.keys(TABS) as Tab[]).map((t) => (
            <a key={t} href={`#/${t}`} aria-current={t === tab ? "page" : undefined}>
              {TABS[t][0]}
              {t === "social" && me && me.unread > 0 && <span className="count">{me.unread}</span>}
            </a>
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
        {state.status === "loading" && <p className="notice">Loading markets…</p>}
        {state.status === "error" && (
          <p className="notice error" role="alert">
            {state.message}
          </p>
        )}
        {state.status === "ready" && <View exchange={state.exchange} route={route} />}
      </main>
    </>
  );
}
