import type { IncomingMessage } from "node:http";

/** An answer other than success; the message is shown to the user. */
export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const usage = new Map<string, { count: number; until: number }>();
setInterval(() => {
  for (const [key, u] of usage) if (u.until < Date.now()) usage.delete(key);
}, 60_000).unref();

/** Allows `max` calls with the same key within `seconds`. */
export function limit(key: string, max: number, seconds: number) {
  const known = usage.get(key);
  const entry =
    known && known.until > Date.now() ? known : { count: 0, until: Date.now() + seconds * 1_000 };
  usage.set(key, entry);
  if (++entry.count > max) throw new HttpError(429, "Too many requests, please wait a moment.");
}

const MAX_BODY_BYTES = 100_000;

export async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "Too much data.");
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {
    // falls through
  }
  throw new HttpError(400, "Invalid request.");
}
