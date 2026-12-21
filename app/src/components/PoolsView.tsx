import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { useEffect, useState } from "react";
import { compact, display, editable, percent } from "../lib/format.ts";
import { matchingDeposit, parseAmount, withSlippage } from "../lib/math.ts";
import {
  SOL,
  lpMintAddress,
  lpReserves,
  poolAddress,
  type Pool,
  type Token,
} from "../lib/moonswap.ts";
import { useBalances, useSend, type Exchange } from "../lib/useMoonSwap.ts";
import { ActionButton, AmountField, Rows, StatusMessage } from "./ui.tsx";

const SLIPPAGE = 100n;

export function PoolsView({ exchange }: { exchange: Exchange }) {
  const [selected, setSelected] = useState<string | null>(null);
  const pool = exchange.pools.find((p) => p.address.toBase58() === selected);
  if (pool) return <PoolDetail exchange={exchange} pool={pool} onBack={() => setSelected(null)} />;
  return (
    <>
      <section className="card wide">
        <h1>Pools</h1>
        <p className="small">
          Wer Token und SOL einzahlt, erhält einen Teil jeder Handelsgebühr. Weicht der Kurs stark
          vom Einzahlungskurs ab, kann der Bestand weniger wert sein als bloßes Halten.
        </p>
        {exchange.pools.length === 0 && <p>Noch keine Pools vorhanden.</p>}
        <ul className="pools">
          {exchange.pools.map((p) => {
            const token = exchange.tokenOf(p);
            const [tokens, sol] = lpReserves(p);
            return (
              <li key={p.address.toBase58()}>
                <button type="button" onClick={() => setSelected(p.address.toBase58())}>
                  <strong>{token.symbol} / SOL</strong>
                  <span>
                    {compact(Number(tokens) / 10 ** token.decimals)} {token.symbol} ·{" "}
                    {compact(Number(sol) / 1e9)} SOL
                  </span>
                  {p.state.refundsEnabled && <span className="badge">Erstattung in MSW</span>}
                </button>
              </li>
            );
          })}
        </ul>
      </section>
      <CreatePool exchange={exchange} onCreated={setSelected} />
    </>
  );
}

function CreatePool(props: { exchange: Exchange; onCreated: (address: string) => void }) {
  const { exchange, onCreated } = props;
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const { status, send, busy } = useSend(exchange.refresh);

  const create = async () => {
    setProblem(null);
    let mint: PublicKey;
    try {
      mint = new PublicKey(text.trim());
    } catch {
      return setProblem("Das ist keine gültige Mint-Adresse.");
    }
    if (mint.equals(SOL.mint)) return setProblem("SOL ist in jedem Pool schon die Gegenseite.");
    const address = poolAddress(mint);
    if (exchange.poolAt(address)) return onCreated(address.toBase58());
    const [token] = await exchange.client.tokens([mint]);
    if (!token) return setProblem("Unter dieser Adresse gibt es keinen Token.");
    if (await send((user) => exchange.client.createPool(user, token)))
      onCreated(address.toBase58());
  };

  return (
    <section className="card wide">
      <h2>Neuen Markt erstellen</h2>
      <p className="small">
        Jeder Token kann gegen SOL gelistet werden. Erstattung und Margin-Handel schaltet das
        MoonSwap-Team pro Markt frei.
      </p>
      <label className="text">
        Mint-Adresse des Tokens
        <input value={text} spellCheck={false} onChange={(e) => setText(e.target.value)} />
      </label>
      <ActionButton disabled={!text.trim()} busy={busy} onClick={() => void create()}>
        Markt erstellen
      </ActionButton>
      {problem && (
        <p className="notice error" role="alert">
          {problem}
        </p>
      )}
      <StatusMessage status={status} />
    </section>
  );
}

function PoolDetail(props: { exchange: Exchange; pool: Pool; onBack: () => void }) {
  const { exchange, pool, onBack } = props;
  const { client } = exchange;
  const token = exchange.tokenOf(pool);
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
        <button type="button" className="link" onClick={onBack}>
          ← Alle Pools
        </button>
        <h1>{token.symbol} / SOL</h1>
        {isEmpty && (
          <p className="small">Der Pool ist leer: Deine erste Einlage legt den Preis fest.</p>
        )}
        <AmountField
          label={`${token.symbol} einzahlen`}
          value={tokenText}
          onChange={(v) => edit("token", v)}
          unit={token.symbol}
          balance={{ amount: balanceOf(token), token }}
        />
        <AmountField
          label="SOL einzahlen"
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
          {lacking ? `Nicht genug ${lacking.symbol}` : "Liquidität hinzufügen"}
        </ActionButton>
        <StatusMessage status={adding.status} />
      </section>
      {(shares > 0n || removing.status.kind !== "idle") && (
        <section className="card">
          <h2>Deine Einlage</h2>
          {supply > 0n && <p>{percent(Number(shares) / Number(supply))} des Pools</p>}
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
          <Rows
            rows={[
              ["Du erhältst", `${display(outTokens, token.decimals)} ${token.symbol}`],
              ["und", `${display(outSol, 9)} SOL`],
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
            Liquidität abziehen
          </ActionButton>
          <StatusMessage status={removing.status} />
        </section>
      )}
    </>
  );
}
