import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { useEffect, useState } from "react";
import { compact, display, editable, percent } from "../lib/format.ts";
import { matchingDeposit, parseAmount, withSlippage } from "../lib/math.ts";
import {
  SOL,
  lpMintAddress,
  lpReserves,
  type Pool,
  type Token,
} from "../lib/moonswap.ts";
import { useBalances, useSend, type Exchange } from "../lib/useMoonSwap.ts";
import { ActionButton, AmountField, Rows, StatusMessage } from "./ui.tsx";

const SLIPPAGE = 100n;

/** Liquidity for MSW/SOL, the only market that does not run through Jupiter. */
export function PoolView({ exchange }: { exchange: Exchange }) {
  const { mswPool } = exchange;
  if (!mswPool) return <p className="notice">The MSW/SOL pool has not been opened yet.</p>;
  return <PoolDetail exchange={exchange} pool={mswPool} />;
}

function PoolDetail({ exchange, pool }: { exchange: Exchange; pool: Pool }) {
  const { client, msw: token } = exchange;
  const [reserveToken, reserveSol] = lpReserves(pool);
  const isEmpty = reserveToken === 0n;
  const lp: Token = {
    mint: lpMintAddress(pool.address),
    program: TOKEN_PROGRAM_ID,
    decimals: 9,
    symbol: "LP",
    name: "LP",
  };
  const balanceOf = useBalances(client, [token, SOL, lp], exchange.version);
  const [tokenText, setTokenText] = useState("");
  const [solText, setSolText] = useState("");
  const [share, setShare] = useState(100);
  const adding = useSend(exchange.refresh);
  const removing = useSend(exchange.refresh);

  // After the first deposit the pool ratio dictates the second amount.
  const edit = (side: "token" | "sol", text: string) => {
    adding.reset();
    const isToken = side === "token";
    (isToken ? setTokenText : setSolText)(text);
    if (isEmpty) return;
    const amount = parseAmount(text, isToken ? token.decimals : 9);
    const other = amount
      ? isToken
        ? editable(matchingDeposit(amount, reserveToken, reserveSol), 9)
        : editable(matchingDeposit(amount, reserveSol, reserveToken), token.decimals)
      : "";
    (isToken ? setSolText : setTokenText)(other);
  };
  const tokens = parseAmount(tokenText, token.decimals);
  const lamports = parseAmount(solText, 9);
  const lacks = (t: Token, amount: bigint | null) =>
    amount !== null && amount > (balanceOf(t) ?? amount);
  const lacking = lacks(token, tokens) ? token : lacks(SOL, lamports) ? SOL : null;

  const shares = balanceOf(lp) ?? 0n;
  const [supply, setSupply] = useState(0n);
  useEffect(() => {
    // The program counts 1000 locked shares on top of the minted ones.
    void client.supply(lpMintAddress(pool.address)).then(
      (minted) => setSupply(minted + 1_000n),
      () => {},
    );
  }, [client, pool.address.toBase58(), exchange.version]);
  const burn = (shares * BigInt(share)) / 100n;
  const outTokens = supply ? (reserveToken * burn) / supply : 0n;
  const outSol = supply ? (reserveSol * burn) / supply : 0n;

  const add = async () => {
    if (!tokens || !lamports) return;
    const known = isEmpty ? null : pool;
    if (
      await adding.send((user) =>
        client.addLiquidity(user, token, tokens, lamports, known, SLIPPAGE),
      )
    ) {
      setTokenText("");
      setSolText("");
    }
  };

  return (
    <>
      <section className="card">
        <h1>{token.symbol} / SOL pool</h1>
        <p className="small">
          Deposit MSW together with SOL and earn a part of the trading fees of this pool, which
          holds {compact(Number(reserveToken) / 10 ** token.decimals)} MSW and{" "}
          {compact(Number(reserveSol) / 1e9)} SOL. If the price moves far from where you deposited,
          your share can be worth less than simply holding.
        </p>
        {isEmpty && (
          <p className="small">The pool is empty: your first deposit sets the price.</p>
        )}
        <AmountField
          label={`Deposit ${token.symbol}`}
          value={tokenText}
          onChange={(v) => edit("token", v)}
          unit={token.symbol}
          balance={{ amount: balanceOf(token), token }}
        />
        <AmountField
          label="Deposit SOL"
          value={solText}
          onChange={(v) => edit("sol", v)}
          unit="SOL"
          balance={{ amount: balanceOf(SOL), token: SOL }}
        />
        <ActionButton
          disabled={!tokens || !lamports || lacking !== null}
          busy={adding.busy}
          onClick={() => void add()}
        >
          {lacking ? `Not enough ${lacking.symbol}` : "Add liquidity"}
        </ActionButton>
        <StatusMessage status={adding.status} />
      </section>
      {(shares > 0n || removing.status.kind !== "idle") && (
        <section className="card">
          <h2>Your share</h2>
          {supply > 0n && <p>{percent(Number(shares) / Number(supply))} of the pool</p>}
          <label className="text">
            Withdraw: {share}%
            <input
              type="range"
              min={1}
              max={100}
              value={share}
              onChange={(e) => setShare(Number(e.target.value))}
            />
          </label>
          <Rows
            rows={[
              ["You receive", `${display(outTokens, token.decimals)} ${token.symbol}`],
              ["and", `${display(outSol, 9)} SOL`],
            ]}
          />
          <ActionButton
            disabled={outTokens === 0n || outSol === 0n}
            busy={removing.busy}
            onClick={() =>
              void removing.send((user) =>
                client.removeLiquidity(
                  user,
                  token,
                  burn,
                  withSlippage(outTokens, SLIPPAGE),
                  withSlippage(outSol, SLIPPAGE),
                ),
              )
            }
          >
            Remove liquidity
          </ActionButton>
          <StatusMessage status={removing.status} />
        </section>
      )}
    </>
  );
}
