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
