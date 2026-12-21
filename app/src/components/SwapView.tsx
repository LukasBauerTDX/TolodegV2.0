import { NATIVE_MINT } from "@solana/spl-token";
import { useMemo, useState } from "react";
import { parseAmount, withSlippage } from "../lib/math.ts";
import {
  NETWORK_FEE_LAMPORTS,
  estimateReward,
  feesOf,
  findRoute,
  type MoonSwapClient,
} from "../lib/moonswap.ts";
import { useBalances, useSend, type Market } from "../lib/useMoonSwap.ts";
import { ActionButton, AmountField, StatusMessage, TokenSelect, display, editable, percent } from "./ui.tsx";

/** Stays in the wallet for fees and new token accounts when "Max" is used on SOL. */
const SOL_RESERVE = 10_000_000n;
const SLIPPAGE_OPTIONS = [10n, 50n, 100n, 300n];

export function SwapView(props: {
  client: MoonSwapClient;
  market: Market;
  refresh: () => Promise<void>;
}) {
  const { client, market, refresh } = props;
  const { config, pools, tokens, msw } = market;
  const [mintIn, setMintIn] = useState(NATIVE_MINT.toBase58());
  const [mintOut, setMintOut] = useState(msw.mint.toBase58());
  const [text, setText] = useState("");
  const [slippage, setSlippage] = useState(50n);
  const { status, send, reset } = useSend(refresh);

  const list = [...tokens.values()];
  const tokenIn = tokens.get(mintIn)!;
  const tokenOut = tokens.get(mintOut)!;
  const balances = useBalances(client, [tokenIn, tokenOut], market);
  const balanceIn = balances.get(mintIn);
  const amountIn = parseAmount(text, tokenIn.decimals);

  const route = useMemo(
    () =>
      amountIn ? findRoute(pools, tokenIn.mint, tokenOut.mint, amountIn, feesOf(config)) : null,
    [amountIn, pools, tokenIn, tokenOut, config],
  );
  const reward = route ? estimateReward(route, pools, config, market.rewardVault) : 0n;
  const minimum = route ? withSlippage(route.amountOut, slippage) : 0n;

  // Large amounts need fewer decimals to fit; the exact minimum is listed below.
  const outDigits = route && route.amountOut >= 1_000n * 10n ** BigInt(tokenOut.decimals) ? 2 : 6;

  const choose = (side: "in" | "out", mint: string) => {
    reset();
    // Picking the token of the other side swaps both.
    if (mint === (side === "in" ? mintOut : mintIn)) return flip();
    (side === "in" ? setMintIn : setMintOut)(mint);
  };
  const flip = () => {
    reset();
    setMintIn(mintOut);
    setMintOut(mintIn);
    setText("");
  };

  let problem: string | null = null;
  if (!text) problem = "Betrag eingeben";
  else if (!amountIn) problem = "Ungültiger Betrag";
  else if (!route) problem = "Keine Route mit Liquidität";
  else if (balanceIn !== undefined && amountIn > balanceIn)
    problem = `Nicht genug ${tokenIn.symbol}`;

  const swap = async () => {
    if (!route) return;
    const ok = await send((user) =>
      client.swap(user, route, tokenIn, tokenOut, minimum, config, pools, msw),
    );
    if (ok) setText("");
  };

  return (
    <section className="card">
      <h1>Tauschen</h1>
      <AmountField
        label="Du gibst"
        value={text}
        onChange={(value) => {
          reset();
          setText(value);
        }}
        token={
          <TokenSelect
            label="Token, den du gibst"
            tokens={list}
            value={tokenIn}
            onChange={(m) => choose("in", m)}
          />
        }
        balance={
          balanceIn === undefined
            ? undefined
            : {
                amount: balanceIn,
                decimals: tokenIn.decimals,
                onMax: () => {
                  const reserve = tokenIn.mint.equals(NATIVE_MINT) ? SOL_RESERVE : 0n;
                  const max = balanceIn > reserve ? balanceIn - reserve : 0n;
                  setText(editable(max, tokenIn.decimals));
                },
              }
        }
      />
      <button type="button" className="flip" aria-label="Richtung umkehren" onClick={flip}>
        ↓
      </button>
      <AmountField
        label="Du erhältst"
        value={route ? editable(route.amountOut, tokenOut.decimals, outDigits) : ""}
        token={
          <TokenSelect
            label="Token, den du erhältst"
            tokens={list}
            value={tokenOut}
            onChange={(m) => choose("out", m)}
          />
        }
        balance={
          balances.has(mintOut)
            ? { amount: balances.get(mintOut)!, decimals: tokenOut.decimals }
            : undefined
        }
      />

      {route && (
        <>
          <div className="reward">
            <span>MSW-Reward (geschätzt)</span>
            <strong>{reward > 0n ? `+${display(reward, msw.decimals)} MSW` : "keiner"}</strong>
          </div>
          <dl>
            {route.mints.length > 2 && (
              <div>
                <dt>Route</dt>
                <dd>
                  {route.mints.map((m) => tokens.get(m.toBase58())?.symbol ?? "?").join(" → ")}
                </dd>
              </div>
            )}
            <div>
              <dt>Mindestens</dt>
              <dd>
                {display(minimum, tokenOut.decimals)} {tokenOut.symbol}
              </dd>
            </div>
            <div className={route.priceImpact > 0.05 ? "warn" : ""}>
              <dt>Preiseinfluss inkl. Gebühren</dt>
              <dd>{percent(route.priceImpact)}</dd>
            </div>
            <div>
              <dt>Netzwerkgebühr</dt>
              <dd>{display(NETWORK_FEE_LAMPORTS, 9)} SOL</dd>
            </div>
          </dl>
        </>
      )}
      <fieldset>
        <legend>Slippage-Toleranz</legend>
        {SLIPPAGE_OPTIONS.map((option) => (
          <label key={option.toString()}>
            <input
              type="radio"
              name="slippage"
              checked={option === slippage}
              onChange={() => setSlippage(option)}
            />
            <span>{percent(Number(option) / 10_000)}</span>
          </label>
        ))}
      </fieldset>
      <ActionButton
        disabled={problem !== null}
        busy={status.kind === "pending"}
        onClick={() => void swap()}
      >
        {problem ?? "Tauschen"}
      </ActionButton>
      <StatusMessage status={status} />
    </section>
  );
}
