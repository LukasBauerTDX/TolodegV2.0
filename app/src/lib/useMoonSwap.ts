import { NATIVE_MINT } from "@solana/spl-token";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import {
  PublicKey,
  Transaction,
  type Connection,
  type TransactionInstruction,
} from "@solana/web3.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchInfo, type SiteInfo } from "./api.ts";
import {
  MoonSwapClient,
  REWARD_VAULT,
  SOL,
  describeError,
  poolAddress,
  type ConfigState,
  type Order,
  type Pool,
  type StakeAccount,
  type StakePool,
  type Token,
} from "./moonswap.ts";

/** Something traded against SOL: MSW in its own pool, everything else through Jupiter. */
export interface Market {
  token: Token;
  pool?: Pool;
}

/** What works with Jupiter alone, before MoonSwap's program is deployed. */
export interface Board {
  client: MoonSwapClient;
  refresh: () => Promise<void>;
  /** Open orders of everyone. */
  orders: Order[];
  /** MSW first, then the tokens listed by the server. */
  markets: Market[];
  /** Looks up unknown tokens, for lists of past trades. */
  learnTokens: (addresses: string[]) => Promise<void>;
  widget: SiteInfo["widget"];
  /** Changes with every full reload, not with live prices. */
  version: object;
  /** By mint, or address of the MSW pool. */
  tokenAt: (address: string) => Token | undefined;
}

/** Everything the program adds. */
export interface Exchange extends Board {
  config: ConfigState;
  msw: Token;
  /** MSW/SOL, also the price source of fee refunds. Null before setup has opened it. */
  mswPool: Pool | null;
  rewardVault: bigint;
  stakePool: StakePool | null;
  /** Stake of the connected wallet. */
  stake: StakeAccount | null;
}

export type ExchangeState =
  | { status: "loading" }
  | { status: "error"; message: string }
  /** The program is not deployed or set up yet: only the widget works. */
  | { status: "widgetOnly"; info: SiteInfo; board: Board }
  | { status: "ready"; info: SiteInfo; exchange: Exchange };

const REFRESH_MS = 5_000;

export function useExchange(): ExchangeState {
  const { connection } = useConnection();
  const { publicKey } = useWallet();
  const client = useMemo(() => new MoonSwapClient(connection), [connection]);
  const cache = useMemo(() => new Map([[NATIVE_MINT.toBase58(), SOL]]), [client]);
  const site = useRef<SiteInfo>(null);
  const [state, setState] = useState<ExchangeState>({ status: "loading" });

  const loadSite = useCallback(async () => {
    if (site.current) return site.current;
    const info = await fetchInfo();
    // Jupiter's list has nicer names than the tokens themselves.
    for (const token of await client.tokens(info.tokens.map((t) => new PublicKey(t.mint)))) {
      const { mint, symbol, name } = info.tokens.find((t) => t.mint === token.mint.toBase58())!;
      cache.set(mint, { ...token, symbol, name });
    }
    return (site.current = info);
  }, [client, cache]);
  const learnTokens = useCallback(
    async (addresses: string[]) => {
      const missing = addresses.filter((a) => !cache.has(a)).map((a) => new PublicKey(a));
      for (const token of await client.tokens(missing)) cache.set(token.mint.toBase58(), token);
    },
    [client, cache],
  );

  const refresh = useCallback(async () => {
    try {
      const [info, config] = await Promise.all([loadSite(), client.config()]);
      const listed = info.tokens
        .filter((t) => t.spot !== false && cache.has(t.mint))
        .map((t): Market => ({ token: cache.get(t.mint)! }));
      const board: Board = {
        client,
        refresh,
        orders: [],
        markets: listed,
        learnTokens,
        widget: info.widget,
        version: {},
        tokenAt: (address) => cache.get(address),
      };
      if (!config) return setState({ status: "widgetOnly", info, board });
      const mswMint = config.mswMint.toBase58();
      const [mswPool, orders, stakePool, stake, rewardVault] = await Promise.all([
        client.pool(config.mswMint),
        client.orders(),
        client.stakePool(),
        publicKey ? client.stakeOf(publicKey) : null,
        client.tokenBalance(REWARD_VAULT),
      ]);
      const mine = orders.filter((o) => publicKey && o.state.owner.equals(publicKey));
      await learnTokens([mswMint, ...mine.map((o) => o.state.tokenMint.toBase58())]);
      const msw = cache.get(mswMint);
      if (!msw) throw new Error("The MSW token was not found.");
      const markets = [
        ...(mswPool && !mswPool.state.reserveSol.isZero() ? [{ token: msw, pool: mswPool }] : []),
        ...listed,
      ];
      const poolKey = poolAddress(config.mswMint).toBase58();
      setState({
        status: "ready",
        info,
        exchange: {
          ...board,
          config,
          msw,
          mswPool,
          rewardVault,
          orders: orders.filter((o) => cache.has(o.state.tokenMint.toBase58())),
          stakePool,
          stake,
          markets,
          tokenAt: (address) => (address === poolKey ? msw : cache.get(address)),
        },
      });
    } catch (error) {
      // Keep showing the last known state if only a refresh failed.
      setState((old) =>
        old.status === "ready" || old.status === "widgetOnly" ? old : { status: "error", message: describeError(error) },
      );
    }
  }, [client, cache, publicKey, loadSite, learnTokens]);

  usePolling(refresh, REFRESH_MS);
  return state;
}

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

/** Waits for a signature by asking; the server passes no WebSockets on. */
export async function confirm(
  connection: Connection,
  signature: string,
  lastValidBlockHeight: number,
) {
  for (;;) {
    const { value } = await connection.getSignatureStatuses([signature]);
    const status = value[0];
    if (status?.err) throw new Error(JSON.stringify(status.err));
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized")
      return;
    if (!status && (await connection.getBlockHeight("confirmed")) > lastValidBlockHeight)
      throw new Error("The transaction expired without being executed. Please try again.");
    await new Promise((r) => setTimeout(r, 1_000));
  }
}

export function useSend(refresh: () => Promise<void>) {
  const { connection } = useConnection();
  const { publicKey, signTransaction, sendTransaction } = useWallet();
  const [status, setStatus] = useState<TxStatus>({ kind: "idle" });

  /** `build` returns instructions, or a transaction that others have signed already. */
  const send = async (
    build: (user: PublicKey) => Promise<TransactionInstruction[] | Transaction>,
  ) => {
    if (!publicKey) return false;
    setStatus({ kind: "pending" });
    try {
      const latest = await connection.getLatestBlockhash();
      const built = await build(publicKey);
      const tx = Array.isArray(built)
        ? new Transaction({ feePayer: publicKey, ...latest }).add(...built)
        : built;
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
      await confirm(connection, signature, latest.lastValidBlockHeight);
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
