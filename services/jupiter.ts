// Client of Jupiter's Swap, Tokens and Price API (https://developers.jup.ag/docs). The keeper
// fills limit orders and swaps fees with it, the API shows its prices. Traders use the widget.
//   JUPITER_API_KEY  optional key from https://portal.jup.ag; allows more requests
//   JUPITER_URL      another address, such as the local mock (npm run mock-jupiter)
import { NATIVE_MINT } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { FILL_BYTES, MAX_TRANSACTION_BYTES, type JupiterQuote } from "../app/src/lib/jupiter.ts";
import { networkOf } from "../scripts/deployment.ts";
import { HttpError } from "./http.ts";

const API_KEY = process.env.JUPITER_API_KEY ?? "";
const URL = process.env.JUPITER_URL ?? "https://api.jup.ag";
const TIMEOUT_MS = 8_000;
/** Per request. */
const MAX_PRICES = 50;
const SOL = NATIVE_MINT.toBase58();
const U64_MAX = 2n ** 64n - 1n;
/** `SetComputeUnitPrice` of the compute budget program, followed by a u64. */
const SET_UNIT_PRICE = 3;

/** Jupiter only knows mainnet. */
export const isEnabledOn = (genesisHash: string) =>
  Boolean(process.env.JUPITER_URL) || networkOf(genesisHash) === "mainnet";

const address = (value: unknown) => new PublicKey(value as string).toBase58();
function isAddress(value: string) {
  try {
    return address(value) === value;
  } catch {
    return false;
  }
}

const warned = new Set<string>();
/** Pairs without a route are nothing special, so every kind of error is only logged once. */
function warnOnce(status: number, text: string) {
  const kind = `${status} ${text.slice(0, 40)}`;
  if (warned.size < 100 && !warned.has(kind))
    console.warn(`Jupiter answered ${status}: ${text.slice(0, 300)}`);
  warned.add(kind);
}

async function get(path: string, params: Record<string, string>): Promise<any> {
  let response: Response;
  try {
    response = await fetch(`${URL}${path}?${new URLSearchParams(params)}`, {
      headers: API_KEY ? { "x-api-key": API_KEY } : {},
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new HttpError(502, "Jupiter cannot be reached right now.");
  }
  if (response.ok) return response.json();
  warnOnce(response.status, await response.text());
  if (response.status === 401 || response.status === 403)
    throw new HttpError(502, "Jupiter rejected the API key of this server.");
  if (response.status === 429)
    throw new HttpError(429, "Too many requests to Jupiter, please wait a moment.");
  if (response.status >= 500) throw new HttpError(502, "Jupiter has a problem right now.");
  throw new HttpError(404, "Jupiter found no route for this trade.");
}

// --- quotes

export interface QuoteRequest {
  sell: string;
  buy: string;
  amount: string;
  taker: string;
  /** Basis points. */
  slippage: string;
  /** Wallet that gets the SOL instead of the taker. */
  receiver?: string;
}

export function buildParams(q: QuoteRequest): Record<string, string> {
  const invalid = (what: string) => new HttpError(400, `Invalid ${what}.`);
  if (![q.sell, q.buy, q.taker, q.receiver ?? q.taker].every(isAddress)) throw invalid("address");
  if (q.sell === q.buy) throw invalid("pair");
  if (!/^[1-9]\d{0,19}$/.test(q.amount) || BigInt(q.amount) > U64_MAX) throw invalid("amount");
  const slippage = Number(q.slippage);
  if (!Number.isInteger(slippage) || slippage < 0 || slippage > 5_000) throw invalid("slippage");
  return {
    inputMint: q.sell,
    outputMint: q.buy,
    amount: q.amount,
    taker: q.taker,
    slippageBps: String(slippage),
    maxBytes: String(MAX_TRANSACTION_BYTES - FILL_BYTES),
    ...(q.receiver && { nativeDestinationAccount: q.receiver }),
  };
}

/** Reads an answer of `/build`; throws if anything is not as documented. */
export function parseQuote(data: any): JupiterQuote {
  const amount = (value: unknown) => {
    if (!/^\d+$/.test(String(value))) throw new Error("amount is missing");
    return String(value);
  };
  const budget = data.computeBudgetInstructions.map((ix: any) => Buffer.from(ix.data, "base64"));
  const price: Buffer | undefined = budget.find((b: Buffer) => b[0] === SET_UNIT_PRICE);
  return {
    amountOut: amount(data.outAmount),
    minAmountOut: amount(data.otherAmountThreshold),
    unitPrice: String(price?.readBigUInt64LE(1) ?? 0n),
    instructions: [
      ...data.setupInstructions,
      data.swapInstruction,
      ...(data.cleanupInstruction ? [data.cleanupInstruction] : []),
      ...data.otherInstructions,
    ].map((ix: any) => ({
      programId: address(ix.programId),
      accounts: ix.accounts.map((a: any) => ({
        pubkey: address(a.pubkey),
        isSigner: Boolean(a.isSigner),
        isWritable: Boolean(a.isWritable),
      })),
      data: String(ix.data),
    })),
    lookupTables: Object.keys(data.addressesByLookupTableAddress ?? {}).map(address),
  };
}

export async function quote(request: QuoteRequest): Promise<JupiterQuote> {
  const data = await get("/swap/v2/build", buildParams(request));
  try {
    return parseQuote(data);
  } catch (error) {
    console.error("Unexpected answer of Jupiter:", String(error), JSON.stringify(data).slice(0, 300));
    throw new HttpError(502, "Jupiter sent an unexpected answer.");
  }
}

// --- prices and tokens; answers are shared between all visitors

const cache = new Map<string, { until: number; value: Promise<any> }>();
function shared(path: string, params: Record<string, string>, keepMs: number): Promise<any> {
  const key = path + new URLSearchParams(params);
  const known = cache.get(key);
  if (known && known.until > Date.now()) return known.value;
  const value = get(path, params);
  cache.set(key, { until: Date.now() + keepMs, value });
  value.catch(() => cache.delete(key));
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
  return value;
}

/** Lamports per base unit; tokens without a known price are left out. */
export async function pricesInSol(mints: string[]): Promise<Record<string, number>> {
  const prices: Record<string, number> = {};
  for (let i = 0; i < mints.length; i += MAX_PRICES - 1) {
    const ids = [SOL, ...mints.slice(i, i + MAX_PRICES - 1)].join();
    const { [SOL]: sol, ...tokens } = await shared("/price/v3", { ids }, 10_000);
    for (const [mint, token] of Object.entries<any>(tokens))
      if (token?.usdPrice && sol?.usdPrice)
        prices[mint] = (token.usdPrice / sol.usdPrice) * 10 ** (9 - token.decimals);
  }
  return prices;
}

/** What Jupiter knows about tokens, by mint. */
export async function tokenInfo(mints: string[]): Promise<Record<string, any>> {
  const list: any[] = await shared("/tokens/v2/search", { query: mints.join() }, 15_000);
  return Object.fromEntries(list.map((t) => [t.id, t]));
}
