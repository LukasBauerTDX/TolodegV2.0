// Client of the 0x Swap API for Solana (open beta, mainnet only). Everything specific to
// its format lives in this file; the app only sees the normalized `ZeroExQuote`.
//   ZEROEX_API_KEY   key from https://dashboard.0x.org; stays on the server
//   ZEROEX_URL       another address, such as the local mock (npm run mock-0x)
import { NATIVE_MINT } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import type { ZeroExQuote } from "../app/src/lib/api.ts";
import { OWN_BYTES } from "../app/src/lib/zeroex.ts";
import { HttpError } from "./http.ts";

const API_KEY = process.env.ZEROEX_API_KEY ?? "";
const URL = process.env.ZEROEX_URL ?? "https://api.0x.org";
const TIMEOUT_MS = 8_000;
/** 0x marks native SOL with an address of ones and reserves the usual one for wrapped SOL. */
const NATIVE = "So11111111111111111111111111111111111111111";
const U64_MAX = 2n ** 64n - 1n;

export const isEnabled = Boolean(API_KEY || process.env.ZEROEX_URL);

export interface QuoteRequest {
  sell: string;
  buy: string;
  amount: string;
  taker: string;
  /** Basis points. */
  slippage: string;
  /** What the route becomes a part of. */
  use: keyof typeof OWN_BYTES;
}

/** Addresses arrive as arrays of 32 numbers; text is accepted as well. */
const address = (value: unknown) =>
  (typeof value === "string"
    ? new PublicKey(value)
    : new PublicKey(Uint8Array.from(value as number[]))
  ).toBase58();
const token = (mint: string) => (mint === NATIVE_MINT.toBase58() ? NATIVE : mint);

export function requestBody(q: QuoteRequest) {
  const invalid = (what: string) => new HttpError(400, `Invalid ${what}.`);
  for (const key of [q.sell, q.buy, q.taker]) {
    try {
      new PublicKey(key);
    } catch {
      throw invalid("address");
    }
  }
  if (q.sell === q.buy) throw invalid("pair");
  if (!/^[1-9]\d{0,19}$/.test(q.amount) || BigInt(q.amount) > U64_MAX) throw invalid("amount");
  const slippage = Number(q.slippage);
  if (!Number.isInteger(slippage) || slippage < 0 || slippage > 5_000) throw invalid("slippage");
  // The newer v1 transactions need a wallet and a Solana library that know them; web3.js 1.x
  // does not. `amount_in` is a u64. JSON.stringify would round big numbers, hence the raw text.
  return (
    `{"token_in":"${token(q.sell)}","token_out":"${token(q.buy)}","amount_in":${q.amount},` +
    `"taker":"${q.taker}","slippage_bps":${slippage},"transaction_version":"v0",` +
    `"reserve_transaction_bytes":${OWN_BYTES[q.use]}}`
  );
}

/** Reads an answer of 0x; throws if anything is not as documented. */
export function parseQuote(text: string): ZeroExQuote {
  // Same here: keep the exact digits of the amounts.
  const exact = text.replace(/("(?:min_)?amount_out"\s*:\s*)(\d+)/g, '$1"$2"');
  const data = JSON.parse(exact);
  const amount = (value: unknown) => {
    if (!/^\d+$/.test(String(value))) throw new Error("amount is missing");
    return String(value);
  };
  return {
    amountOut: amount(data.amount_out),
    minAmountOut: amount(data.min_amount_out),
    instructions: data.instructions.map((ix: any) => ({
      programId: address(ix.program_id),
      accounts: ix.accounts.map((a: any) => ({
        pubkey: address(a.pubkey),
        isSigner: Boolean(a.is_signer),
        isWritable: Boolean(a.is_writable),
      })),
      data: Buffer.from(ix.data, typeof ix.data === "string" ? "base64" : undefined).toString(
        "base64",
      ),
    })),
    lookupTables: (data.address_lookup_tables ?? []).map(address),
  };
}

const warned = new Set<string>();
/** Pairs without a route are nothing special, so every kind of error is only logged once. */
function warnOnce(status: number, text: string) {
  const kind = `${status} ${/"code"\s*:\s*"([^"]*)"/.exec(text)?.[1] ?? ""}`;
  if (warned.size < 100 && !warned.has(kind)) console.warn(`0x answered ${status}: ${text.slice(0, 300)}`);
  warned.add(kind);
}

export async function quote(request: QuoteRequest): Promise<ZeroExQuote> {
  if (!isEnabled) throw new HttpError(503, "0x is not configured on this server.");
  const body = requestBody(request);
  let response: Response;
  try {
    response = await fetch(`${URL}/solana/swap-instructions`, {
      method: "POST",
      headers: { "content-type": "application/json", "0x-api-key": API_KEY },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new HttpError(502, "0x cannot be reached right now.");
  }
  const text = await response.text();
  if (!response.ok) {
    warnOnce(response.status, text);
    if (response.status === 401 || response.status === 403)
      throw new HttpError(502, "0x rejected the API key of this server.");
    if (response.status === 429)
      throw new HttpError(429, "Too many requests to 0x, please wait a moment.");
    if (response.status >= 500) throw new HttpError(502, "0x has a problem right now.");
    throw new HttpError(404, "0x found no route for this trade.");
  }
  try {
    return parseQuote(text);
  } catch (error) {
    console.error("Unexpected answer of 0x:", String(error), text.slice(0, 300));
    throw new HttpError(502, "0x sent an unexpected answer.");
  }
}
