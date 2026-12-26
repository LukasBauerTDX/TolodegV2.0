// Passes requests of the app on to the RPC server, whose address may contain a key.
import { PROGRAM_ID } from "../app/src/lib/moonswap.ts";
import { RPC_URL } from "./db.ts";
import { HttpError } from "./http.ts";

/** What the app needs; the value tells for how long visitors may share an answer (ms). */
const METHODS: Record<string, number> = {
  getAccountInfo: 1_000,
  getBalance: 1_000,
  getBlockHeight: 1_000,
  getGenesisHash: 3_600_000,
  getLatestBlockhash: 1_000,
  getMinimumBalanceForRentExemption: 3_600_000,
  getMultipleAccounts: 1_000,
  getProgramAccounts: 2_000,
  getSignatureStatuses: 500,
  getTokenSupply: 1_000,
  sendTransaction: 0,
  simulateTransaction: 0,
};
const TIMEOUT_MS = 20_000;

const cache = new Map<string, { until: number; value: Promise<object> }>();

async function forward(method: string, params: unknown): Promise<object> {
  let answer: { result?: unknown; error?: unknown };
  try {
    const response = await fetch(RPC_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 429)
      throw new HttpError(429, "The RPC server gets too many requests, please wait a moment.");
    answer = await response.json();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, "The Solana network cannot be reached right now.");
  }
  return "error" in answer ? { error: answer.error } : { result: answer.result };
}

export async function rpc(request: any, isLocalnet: boolean): Promise<object> {
  const { id, method, params } = request ?? {};
  const isAirdrop = isLocalnet && method === "requestAirdrop";
  if (typeof method !== "string" || !(Object.hasOwn(METHODS, method) || isAirdrop))
    throw new HttpError(403, "This RPC method is not available here.");
  if (method === "getProgramAccounts" && params?.[0] !== PROGRAM_ID.toBase58())
    throw new HttpError(403, "Only accounts of MoonSwap can be listed here.");
  const keepMs = METHODS[method] ?? 0;
  const key = JSON.stringify([method, params]);
  const known = cache.get(key);
  let value = known && known.until > Date.now() ? known.value : undefined;
  if (!value) {
    value = forward(method, params);
    if (keepMs > 0) {
      cache.set(key, { until: Date.now() + keepMs, value });
      value.catch(() => cache.delete(key));
      if (cache.size > 1_000) cache.delete(cache.keys().next().value!);
    }
  }
  return { jsonrpc: "2.0", id, ...(await value) };
}
