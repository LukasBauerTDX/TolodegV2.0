import type { Exchange } from "../lib/useMoonSwap.ts";
import { go } from "../lib/route.ts";
import { LendView } from "./LendView.tsx";
import { PoolsView } from "./PoolsView.tsx";
import { RefundView } from "./RefundView.tsx";
import { StakeView } from "./StakeView.tsx";
import { Choice } from "./ui.tsx";

const VIEWS = {
  stake: ["Stake MSW", StakeView],
  lend: ["Lend", LendView],
  pools: ["Pools", PoolsView],
  refunds: ["Fee refunds", RefundView],
} as const;
type View = keyof typeof VIEWS;

export function EarnView({ exchange, route }: { exchange: Exchange; route: string[] }) {
  const view = Object.hasOwn(VIEWS, route[1] ?? "") ? (route[1] as View) : "stake";
  const Page = VIEWS[view][1];
  const options = Object.fromEntries(
    Object.entries(VIEWS).map(([key, [label]]) => [key, label]),
  ) as Record<View, string>;
  return (
    <>
      <Choice
        label="Ways to earn"
        className="sections"
        options={options}
        value={view}
        onChange={(v) => go(`earn/${v}`)}
      />
      <Page exchange={exchange} />
    </>
  );
}
