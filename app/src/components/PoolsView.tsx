import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { useEffect, useState, type FormEvent } from "react";
import { matchingDeposit, parseAmount, withSlippage } from "../lib/math.ts";
import {
  lpMintAddress,
  poolAddress,
  reservesFrom,
  type MoonSwapClient,
  type Pool,
  type Token,
} from "../lib/moonswap.ts";
import { useBalances, useSend, type Market } from "../lib/useMoonSwap.ts";
import { ActionButton, AmountField, StatusMessage, display, editable, percent } from "./ui.tsx";

const SLIPPAGE = 100n;

interface ViewProps {
  client: MoonSwapClient;
  market: Market;
  refresh: () => Promise<void>;
}

export function PoolsView(props: ViewProps) {
  const { market } = props;
  const [selected, setSelected] = useState<string | null>(null);
  const pool = market.pools.find((p) => p.address.toBase58() === selected);
  if (pool) return <PoolDetail {...props} pool={pool} onBack={() => setSelected(null)} />;

  return (
    <>
      <section className="card wide">
        <h1>Pools</h1>
        {market.pools.length === 0 && <p>Noch keine Pools vorhanden.</p>}
        <ul className="pools">
          {market.pools.map((p) => {
            const [a, b] = poolTokens(market, p);
            if (!a || !b) return null;
            const [reserveA, reserveB] = reservesFrom(p.state, a.mint);
            return (
              <li key={p.address.toBase58()}>
                <button type="button" onClick={() => setSelected(p.address.toBase58())}>
                  <strong>
                    {a.symbol} / {b.symbol}
                  </strong>
                  <span>
                    {display(reserveA, a.decimals)} {a.symbol} · {display(reserveB, b.decimals)}{" "}
                    {b.symbol}
                  </span>
                  {p.state.rewardsEnabled && <span className="badge">MSW-Rewards</span>}
                </button>
              </li>
            );
          })}
        </ul>
      </section>
      <CreatePool {...props} onCreated={setSelected} />
    </>
  );
}

const poolTokens = (market: Market, pool: Pool) => [
  market.tokens.get(pool.state.mintA.toBase58()),
  market.tokens.get(pool.state.mintB.toBase58()),
];

function CreatePool(props: ViewProps & { onCreated: (address: string) => void }) {
  const { client, market, refresh, onCreated } = props;
  const [mints, setMints] = useState<[string, string]>(["", ""]);
  const [problem, setProblem] = useState<string | null>(null);
  const { status, send } = useSend(refresh);

  const create = async () => {
    setProblem(null);
    let keys: PublicKey[];
    try {
      keys = mints.map((m) => new PublicKey(m.trim()));
    } catch {
      return setProblem("Bitte zwei gültige Mint-Adressen eingeben.");
    }
    const address = poolAddress(keys[0]!, keys[1]!).toBase58();
    if (keys[0]!.equals(keys[1]!)) return setProblem("Die beiden Token müssen verschieden sein.");
    if (market.pools.some((p) => p.address.toBase58() === address)) return onCreated(address);
    const [x, y] = await client.tokens(keys);
    if (!x || !y) return setProblem("Mindestens eine Adresse ist kein Token.");
    if (await send((user) => client.createPool(user, x, y))) onCreated(address);
  };

  return (
    <section className="card wide">
      <h2>Neuen Pool erstellen</h2>
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
        }}
      >
        {([0, 1] as const).map((i) => (
          <label key={i} className="text">
            Mint-Adresse {i + 1}
            <input
              value={mints[i]}
              spellCheck={false}
              onChange={(e) =>
                setMints(i === 0 ? [e.target.value, mints[1]] : [mints[0], e.target.value])
              }
            />
          </label>
        ))}
        <ActionButton
          disabled={!mints[0] || !mints[1]}
          busy={status.kind === "pending"}
          onClick={() => void create()}
        >
          Pool erstellen
        </ActionButton>
      </form>
      {problem && (
        <p className="notice error" role="alert">
          {problem}
        </p>
      )}
      <StatusMessage status={status} />
    </section>
  );
}

function PoolDetail(props: ViewProps & { pool: Pool; onBack: () => void }) {
  const { client, market, refresh, pool, onBack } = props;
  const [a, b] = poolTokens(market, pool) as [Token, Token];
  const [reserveA, reserveB] = reservesFrom(pool.state, a.mint);
  const isEmpty = reserveA === 0n;
  const lp: Token = {
    mint: lpMintAddress(pool.address),
    program: TOKEN_PROGRAM_ID,
    decimals: 9,
    symbol: "LP",
    name: "LP",
  };
  const balances = useBalances(client, [a, b, lp], market);
  const [textA, setTextA] = useState("");
  const [textB, setTextB] = useState("");
  const [share, setShare] = useState(100);
  const adding = useSend(refresh);
  const removing = useSend(refresh);

  // After the first deposit the pool ratio dictates the second amount.
  const edit = (side: "a" | "b", text: string) => {
    adding.reset();
    const [own, other, setOwn, setOther] =
      side === "a" ? ([a, b, setTextA, setTextB] as const) : ([b, a, setTextB, setTextA] as const);
    setOwn(text);
    if (isEmpty) return;
    const amount = parseAmount(text, own.decimals);
    const [from, to] = side === "a" ? [reserveA, reserveB] : [reserveB, reserveA];
    setOther(amount ? editable(matchingDeposit(amount, from, to), other.decimals) : "");
  };

  const amountA = parseAmount(textA, a.decimals);
  const amountB = parseAmount(textB, b.decimals);
  const balance = (t: Token) => {
    const amount = balances.get(t.mint.toBase58());
    return amount === undefined ? undefined : { amount, decimals: t.decimals };
  };
  const lacking = [
    [a, amountA] as const,
    [b, amountB] as const,
  ].find(([t, amount]) => amount && amount > (balance(t)?.amount ?? amount));

  const lpBalance = balance(lp)?.amount ?? 0n;
  const [supply, setSupply] = useState(0n);
  useEffect(() => {
    // The program counts 1000 locked shares on top of the minted ones.
    void client.connection.getTokenSupply(lpMintAddress(pool.address)).then(
      ({ value }) => setSupply(BigInt(value.amount) + 1_000n),
      () => {},
    );
  }, [client, pool]);
  const burn = (lpBalance * BigInt(share)) / 100n;
  const outA = supply ? (reserveA * burn) / supply : 0n;
  const outB = supply ? (reserveB * burn) / supply : 0n;

  const add = async () => {
    if (!amountA || !amountB) return;
    const ok = await adding.send((user) =>
      client.addLiquidity(user, a, b, amountA, amountB, [reserveA, reserveB], SLIPPAGE),
    );
    if (ok) {
      setTextA("");
      setTextB("");
    }
  };

  return (
    <>
      <section className="card">
        <button type="button" className="link" onClick={onBack}>
          ← Alle Pools
        </button>
        <h1>
          {a.symbol} / {b.symbol}
        </h1>
        {isEmpty && <p className="small">Der Pool ist leer: Deine erste Einlage legt den Preis fest.</p>}
        <AmountField
          label={`${a.symbol} einzahlen`}
          value={textA}
          onChange={(v) => edit("a", v)}
          token={<span className="token">{a.symbol}</span>}
          balance={balance(a)}
        />
        <AmountField
          label={`${b.symbol} einzahlen`}
          value={textB}
          onChange={(v) => edit("b", v)}
          token={<span className="token">{b.symbol}</span>}
          balance={balance(b)}
        />
        <ActionButton
          disabled={!amountA || !amountB || lacking !== undefined}
          busy={adding.status.kind === "pending"}
          onClick={() => void add()}
        >
          {lacking ? `Nicht genug ${lacking[0].symbol}` : "Liquidität hinzufügen"}
        </ActionButton>
        <StatusMessage status={adding.status} />
      </section>

      {(lpBalance > 0n || removing.status.kind !== "idle") && (
        <section className="card">
          <h2>Deine Position</h2>
          {supply > 0n && <p>{percent(Number(lpBalance) / Number(supply))} des Pools</p>}
          <label className="text">
            Anteil abziehen: {share} %
            <input
              type="range"
              min={1}
              max={100}
              value={share}
              onChange={(e) => setShare(Number(e.target.value))}
            />
          </label>
          <dl>
            {[[a, outA] as const, [b, outB] as const].map(([t, out]) => (
              <div key={t.mint.toBase58()}>
                <dt>Du erhältst</dt>
                <dd>
                  {display(out, t.decimals)} {t.symbol}
                </dd>
              </div>
            ))}
          </dl>
          <ActionButton
            disabled={outA === 0n || outB === 0n}
            busy={removing.status.kind === "pending"}
            onClick={() =>
              void removing.send((user) =>
                client.removeLiquidity(
                  user,
                  a,
                  b,
                  burn,
                  withSlippage(outA, SLIPPAGE),
                  withSlippage(outB, SLIPPAGE),
                ),
              )
            }
          >
            Liquidität abziehen
          </ActionButton>
          <StatusMessage status={removing.status} />
        </section>
      )}
    </>
  );
}
