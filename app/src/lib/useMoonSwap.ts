import { NATIVE_MINT } from "@solana/spl-token";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { Transaction, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  MoonSwapClient,
  REWARD_VAULT,
  SOL,
  describeError,
  lendPoolAddress,
  type ConfigState,
  type LendPool,
  type Order,
  type Pool,
  type Position,
  type StakeAccount,
  type StakePool,
  type Token,
} from "./moonswap.ts";

/** Everything on-chain that the page shows, plus lookups. */
export interface Exchange {
  client: MoonSwapClient;
  refresh: () => Promise<void>;
  config: ConfigState;
  pools: Pool[];
  lendPools: LendPool[];
  /** Open orders of everyone. */
  orders: Order[];
  /** Margin positions of the connected wallet. */
  positions: Position[];
  stakePool: StakePool | null;
  /** Stake of the connected wallet. */
  stake: StakeAccount | null;
  tokens: Token[];
  msw: Token;
  rewardVault: bigint;
  /** Changes with every full reload, not with live prices. */
  version: object;
  tokenOf: (pool: Pool) => Token;
  poolAt: (address: PublicKey) => Pool | undefined;
  lendPoolFor: (mint: PublicKey) => LendPool | undefined;
}

export type ExchangeState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; exchange: Exchange };

const REFRESH_MS = 5_000;

export function useExchange(): ExchangeState {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const client = useMemo(() => new MoonSwapClient(connection), [connection]);
  const cache = useMemo(() => new Map([[NATIVE_MINT.toBase58(), SOL]]), [client]);
  const [state, setState] = useState<ExchangeState>({ status: "loading" });

  const refresh = useCallback(async () => {
    try {
      const [config, allPools, lendPools, orders, positions, stakePool, stake, rewardVault] =
        await Promise.all([
        client.config(),
        client.pools(),
        client.lendPools(),
        client.orders(),
        publicKey ? client.positions(publicKey) : [],
        client.stakePool(),
        publicKey ? client.stakeOf(publicKey) : null,
        client.tokenBalance(REWARD_VAULT),
      ]);
      if (!config) throw new Error("MoonSwap has not been launched on this network yet.");
      const missing = [config.mswMint, ...allPools.map((p) => p.state.tokenMint)].filter(
        (mint) => !cache.has(mint.toBase58()),
      );
      for (const token of await client.tokens(missing)) cache.set(token.mint.toBase58(), token);
      const msw = cache.get(config.mswMint.toBase58());
      if (!msw) throw new Error("The MSW token was not found.");
      // Vetted markets first, then by liquidity.
      const rank = ({ state: s }: Pool) =>
        (s.refundsEnabled ? 1e20 : 0) + Number(s.reserveSol.toString());
      const pools = allPools
        .filter((p) => cache.has(p.state.tokenMint.toBase58()))
        .sort((a, b) => rank(b) - rank(a));
      setState({
        status: "ready",
        exchange: {
          client,
          refresh,
          config,
          pools,
          lendPools,
          orders: orders.filter((o) => pools.some((p) => p.address.equals(o.state.pool))),
          positions,
          stakePool,
          stake,
          tokens: [SOL, ...pools.map((p) => cache.get(p.state.tokenMint.toBase58())!)],
          msw,
          rewardVault,
          version: {},
          tokenOf: (pool) => cache.get(pool.state.tokenMint.toBase58())!,
          poolAt: findPool(pools),
          lendPoolFor: (mint) => lendPools.find((l) => l.address.equals(lendPoolAddress(mint))),
        },
      });
    } catch (error) {
      // Keep showing the last known state if only a refresh failed.
      setState((old) =>
        old.status === "ready" ? old : { status: "error", message: describeError(error) },
      );
    }
  }, [client, cache, publicKey]);

  usePolling(refresh, REFRESH_MS);
  // Prices arrive live; everything else, and prices without a WebSocket, by polling.
  useEffect(
    () =>
      client.watchPools((pool) =>
        setState((old) => {
          if (old.status !== "ready") return old;
          const pools = old.exchange.pools.map((p) =>
            p.address.equals(pool.address) ? pool : p,
          );
          return {
            status: "ready",
            exchange: { ...old.exchange, pools, poolAt: findPool(pools) },
          };
        }),
      ),
    [client],
  );
  return state;
}

const findPool = (pools: Pool[]) => (address: PublicKey) =>
  pools.find((p) => p.address.equals(address));

/** Runs `task` now and then regularly while the page is visible. */
export function usePolling(task: () => Promise<unknown>, ms: number) {
  useEffect(() => {
    void task();
    const timer = setInterval(() => document.hidden || void task(), ms);
    return () => clearInterval(timer);
  }, [task, ms]);
}

/** Data of the indexer. `failed` is set while it cannot be reached. */
export function useRemote<T>(load: () => Promise<T>, ms: number): { data?: T; failed: boolean } {
  const [state, setState] = useState<{ load: unknown; data?: T; failed: boolean }>({
    load,
    failed: false,
  });
  const task = useCallback(
    () =>
      load().then(
        (data) => setState({ load, data, failed: false }),
        () => setState((old) => ({ ...(old.load === load && old), load, failed: true })),
      ),
    [load],
  );
  usePolling(task, ms);
  // Never show the data of the previous market or interval.
  return state.load === load ? state : { failed: false };
}

/** Balances of the connected wallet by mint, reloaded whenever `version` changes. */
export function useBalances(client: MoonSwapClient, tokens: Token[], version: unknown) {
  const { publicKey } = useWallet();
  const [balances, setBalances] = useState(new Map<string, bigint>());
  const key = tokens.map((t) => t.mint.toBase58()).join();
  useEffect(() => {
    let current = true;
    if (!publicKey) {
      setBalances(new Map());
      return;
    }
    void Promise.all(
      tokens.map(async (t) => [t.mint.toBase58(), await client.balance(publicKey, t)] as const),
    ).then(
      (entries) => current && setBalances(new Map(entries)),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [client, publicKey, key, version]);
  return (token: Token) => balances.get(token.mint.toBase58());
}

export type TxStatus =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "success"; signature: string }
  | { kind: "error"; message: string };

export function useSend(refresh: () => Promise<void>) {
  const { connection } = useConnection();
  const { publicKey, signTransaction, sendTransaction } = useWallet();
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
      // The wallet only signs. Sending through our own connection makes sure that the
      // transaction reaches the network this page shows.
      const signature = signTransaction
        ? await connection.sendRawTransaction((await signTransaction(tx)).serialize())
        : await sendTransaction(tx, connection);
      const result = await connection.confirmTransaction({ signature, ...latest });
      if (result.value.err) throw new Error(JSON.stringify(result.value.err));
      // Reload before reporting success, so that forms are only cleared while still locked.
      await refresh();
      setStatus({ kind: "success", signature });
      return true;
    } catch (error) {
      setStatus({ kind: "error", message: describeError(error) });
      return false;
    }
  };
  return {
    status,
    send,
    busy: status.kind === "pending",
    reset: () => setStatus({ kind: "idle" }),
  };
}
