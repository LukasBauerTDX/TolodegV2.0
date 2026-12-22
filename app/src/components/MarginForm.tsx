import { useState } from "react";
import { compact, display, editable, formatQ64, percent } from "../lib/format.ts";
import {
  lamportsToTokens,
  parseAmount,
  parsePrice,
  quoteExactIn,
  spotPrice,
  withSlippage,
} from "../lib/math.ts";
import {
  MAX_OPEN_INTEREST_BPS,
  MIN_COLLATERAL,
  SOL,
  big,
  estimateRefund,
  feeBps,
  lendStats,
  reservesOf,
  type Pool,
} from "../lib/moonswap.ts";
import { useBalances, useSend, type Exchange } from "../lib/useMoonSwap.ts";
import {
  ActionButton,
  AmountField,
  Choice,
  FeeRefund,
  Rows,
  SLIPPAGE,
  Shares,
  StatusMessage,
  spendable,
  type Slippage,
} from "./ui.tsx";

const BPS = 10_000n;

/** Longs and shorts, funded by MoonSwap's lending pools and traded in its own pool. */
export function MarginForm({ exchange, pool }: { exchange: Exchange; pool: Pool }) {
  const { client, config, msw } = exchange;
  const token = exchange.tokenOf(pool);
  const { maxLeverage, maintenanceMarginBps } = config.params;
  const [side, setSide] = useState<"long" | "short">("long");
  const [text, setText] = useState("");
  const [leverage, setLeverage] = useState(2);
  const [profitText, setProfitText] = useState("");
  const [lossText, setLossText] = useState("");
  const [slippage, setSlippage] = useState<Slippage>("50");
  const { status, send, busy, reset } = useSend(exchange.refresh);
  const balanceOf = useBalances(client, [SOL], exchange.version);

  const isLong = side === "long";
  const balance = balanceOf(SOL);
  const collateral = parseAmount(text, 9);
  const reserves = reservesOf(pool);
  const spot = spotPrice(reserves);
  const tenths = BigInt(Math.round(leverage * 10));
  const size = ((collateral ?? 0n) * tenths) / 10n;
  const borrow = isLong ? size - (collateral ?? 0n) : lamportsToTokens(size, spot);
  const quote = quoteExactIn(isLong, isLong ? size : borrow, reserves, feeBps(config));

  // What can still be borrowed: funds of the lenders, and the limit per market.
  const borrowed = isLong ? SOL : token;
  const lendPool = exchange.lendPoolFor(borrowed.mint);
  const cash = lendPool ? big(lendPool.state.cash) : 0n;
  const reserve = isLong ? reserves.sol : reserves.token;
  const used = big(isLong ? pool.state.borrowedSol : pool.state.borrowedToken);
  const quota = (reserve * MAX_OPEN_INTEREST_BPS) / BPS - used;
  const available = quota < cash ? (quota > 0n ? quota : 0n) : cash;

  const margin = BigInt(maintenanceMarginBps);
  let liquidation = 0n;
  let entry = 0n;
  if (quote && collateral) {
    const [sol, tokens] = isLong
      ? [borrow, quote.token]
      : [quote.sol + collateral, borrow];
    liquidation =
      (sol * (1n << 64n) * BPS) / (tokens * (isLong ? BPS - margin : BPS + margin));
    entry = spotPrice({ sol: quote.sol, token: quote.token });
  }

  const profit = parsePrice(profitText, token.decimals);
  const loss = parsePrice(lossText, token.decimals);
  const isWrong = (text: string, price: bigint | null, above: boolean) =>
    text.trim() !== "" && (price === null || (above ? price <= spot : price >= spot));
  const problem = !collateral
    ? null
    : collateral < MIN_COLLATERAL
      ? `At least ${display(MIN_COLLATERAL, 9)} SOL collateral`
      : balance !== undefined && collateral > balance
        ? "Not enough SOL"
        : borrow > available
          ? `Only ${compact(Number(available) / 10 ** borrowed.decimals)} ${borrowed.symbol} can be borrowed`
          : isWrong(profitText, profit, isLong)
            ? `Take profit must be ${isLong ? "above" : "below"} the price`
            : isWrong(lossText, loss, !isLong)
              ? `Stop loss must be ${isLong ? "below" : "above"} the price`
              : null;

  const submit = async () => {
    if (!collateral || !quote) return;
    const minAmountOut = withSlippage(isLong ? quote.token : quote.sol, BigInt(slippage));
    const params = {
      isLong,
      collateral,
      borrow,
      minAmountOut,
      takeProfit: profit ?? 0n,
      stopLoss: loss ?? 0n,
    };
    if (await send((user) => client.openPosition(user, token, params, config, msw))) setText("");
  };
  const edit = (set: (text: string) => void) => (value: string) => {
    reset();
    set(value);
  };

  return (
    <>
      <Choice
        label="Side"
        className="sides"
        options={{ long: "Long", short: "Short" }}
        value={side}
        onChange={(s) => {
          reset();
          setSide(s);
        }}
      />
      <AmountField
        label="Collateral"
        value={text}
        onChange={edit(setText)}
        unit="SOL"
        balance={{ amount: balance, token: SOL }}
      />
      <Shares
        disabled={balance === undefined}
        onPick={(p) => edit(setText)(editable((spendable(SOL, balance!) * p) / 100n, 9))}
      />
      <label className="slider">
        <span>
          Leverage <strong>{leverage.toFixed(1)}×</strong>
        </span>
        <input
          type="range"
          min={1.1}
          max={maxLeverage}
          step={0.1}
          value={leverage}
          onChange={(e) => setLeverage(Number(e.target.value))}
        />
        <span className="ticks" aria-hidden>
          <span>1.1×</span>
          <span>{maxLeverage}×</span>
        </span>
      </label>
      <div className="pair">
        <AmountField
          label="Take profit"
          value={profitText}
          onChange={edit(setProfitText)}
          placeholder="optional"
          unit=""
        />
        <AmountField
          label="Stop loss"
          value={lossText}
          onChange={edit(setLossText)}
          placeholder="optional"
          unit=""
        />
      </div>
      {quote && collateral ? (
        <>
          <Rows
            rows={[
              ["Position size", `${display(size, 9)} SOL`],
              ["Entry price", `≈ ${formatQ64(entry, token.decimals)} SOL`],
              [
                "Liquidation at",
                `≈ ${formatQ64(liquidation, token.decimals)} SOL (${percent(
                  Number(liquidation) / Number(spot) - 1,
                  1,
                  true,
                )})`,
                "warn",
              ],
              [
                "Borrow rate p.a.",
                lendPool ? percent(lendStats(lendPool).borrowRate, 1) : "not available",
              ],
            ]}
          />
          <FeeRefund
            fee={quote.fee}
            refund={estimateRefund(quote.fee, pool, exchange.pools, config, exchange.rewardVault)}
            msw={msw}
          />
        </>
      ) : null}
      <Choice
        label="Slippage tolerance"
        className="labelled"
        options={SLIPPAGE}
        value={slippage}
        onChange={setSlippage}
      />
      <ActionButton
        disabled={!collateral || !quote || problem !== null}
        busy={busy}
        tone={isLong ? "up" : "down"}
        onClick={() => void submit()}
      >
        {problem ?? `Open ${isLong ? "long" : "short"}`}
      </ActionButton>
      <StatusMessage status={status} />
      <p className="hint">
        Leveraged trading can cost you all of your collateral, also through interest or short
        price spikes.
      </p>
    </>
  );
}
