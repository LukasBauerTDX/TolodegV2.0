import { NATIVE_MINT } from "@solana/spl-token";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  MoonSwapClient,
  REWARD_VAULT,
  describeError,
  type ConfigState,
  type Pool,
  type Token,
} from "./moonswap.ts";

export interface Market {
  config: ConfigState;
  pools: Pool[];
  tokens: Map<string, Token>;
  msw: Token;
  rewardVault: bigint;
}

export type MarketState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; market: Market };

const REFRESH_MS = 10_000;

export function useMarket() {
  const { connection } = useConnection();
  const client = useMemo(() => new MoonSwapClient(connection), [connection]);
  const [state, setState] = useState<MarketState>({ status: "loading" });
  const tokenCache = useMemo(() => new Map<string, Token>(), [client]);

  const refresh = useCallback(async () => {
    try {
      const [config, pools, rewardVault] = await Promise.all([
        client.config(),
        client.pools(),
        client.tokenBalance(REWARD_VAULT),
      ]);
      if (!config) throw new Error("MoonSwap ist auf diesem Netzwerk noch nicht gestartet.");
      const mints = [
        NATIVE_MINT,
        config.mswMint,
        ...pools.flatMap((p) => [p.state.mintA, p.state.mintB]),
      ].filter((m) => !tokenCache.has(m.toBase58()));
      for (const token of await client.tokens(mints)) tokenCache.set(token.mint.toBase58(), token);
      const msw = tokenCache.get(config.mswMint.toBase58());
      if (!msw) throw new Error("Der MSW-Token wurde nicht gefunden.");
      setState({
        status: "ready",
        market: { config, pools, tokens: new Map(tokenCache), msw, rewardVault },
      });
    } catch (error) {
      // Keep showing the last known state if only a refresh failed.
      setState((old) =>
        old.status === "ready" ? old : { status: "error", message: describeError(error) },
      );
    }
  }, [client, tokenCache]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  return { client, state, refresh };
}

/** Balances of the connected wallet, reloaded whenever `version` changes. */
export function useBalances(client: MoonSwapClient, tokens: (Token | undefined)[], version: unknown) {
  const { publicKey } = useWallet();
  const [balances, setBalances] = useState(new Map<string, bigint>());
  const key = tokens.map((t) => t?.mint.toBase58()).join();
  useEffect(() => {
    let current = true;
    if (!publicKey) {
      setBalances(new Map());
      return;
    }
    void Promise.all(
      tokens
        .filter((t) => t !== undefined)
        .map(async (t) => [t.mint.toBase58(), await client.balance(publicKey, t)] as const),
    ).then(
      (entries) => current && setBalances(new Map(entries)),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [client, publicKey, key, version]);
  return balances;
}

export type TxStatus =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "success"; signature: string }
  | { kind: "error"; message: string };

export function useSend(onDone: () => Promise<void>) {
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();
  const [status, setStatus] = useState<TxStatus>({ kind: "idle" });

  const send = async (build: (user: PublicKey) => Promise<TransactionInstruction[]>) => {
    if (!publicKey) return false;
    setStatus({ kind: "pending" });
    try {
      const latest = await connection.getLatestBlockhash();
      const tx = new Transaction({ feePayer: publicKey, ...latest }).add(
        ...(await build(publicKey)),
      );
      // Simulate first: errors become readable before the wallet asks for a signature.
      const simulation = await connection.simulateTransaction(tx);
      if (simulation.value.err) {
        throw Object.assign(new Error(JSON.stringify(simulation.value.err)), {
          logs: simulation.value.logs ?? [],
        });
      }
      const signature = await sendTransaction(tx, connection);
      const result = await connection.confirmTransaction({ signature, ...latest });
      if (result.value.err) throw new Error(JSON.stringify(result.value.err));
      setStatus({ kind: "success", signature });
      await onDone();
      return true;
    } catch (error) {
      setStatus({ kind: "error", message: describeError(error) });
      return false;
    }
  };
  return { status, send, reset: () => setStatus({ kind: "idle" }) };
}
