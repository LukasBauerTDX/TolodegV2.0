import type { Board, Exchange } from "../lib/useMoonSwap.ts";
import { JupiterWidget } from "./JupiterWidget.tsx";

/** Simple exchange of any token for any other. Works without the program, too. */
export function SwapView({ board, exchange }: { board: Board; exchange?: Exchange }) {
  const msw = exchange?.mswPool && exchange.msw;
  return (
    <section className="swap" aria-label="Swap">
      <JupiterWidget
        widget={board.widget}
        isRefunded={Boolean(msw)}
        onTrade={() => void board.refresh()}
      />
      {msw && (
        <p className="hint">
          Looking for MSW? It has its own pool:{" "}
          <a href={`#/spot/${msw.mint.toBase58()}`}>trade MSW/SOL</a>.
        </p>
      )}
    </section>
  );
}
