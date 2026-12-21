// Types and client of the social part of services/api.ts.
import { BASE } from "./api.ts";

/** A finished trade, computed by the server from on-chain data. Amounts are lamports. */
export interface TradeResult {
  key: string;
  pool: string;
  kind: "spot" | "long" | "short";
  liquidated: boolean;
  cost: number;
  proceeds: number;
  leverage: number;
  /** Lamports per token base unit. */
  entryPrice: number;
  exitPrice: number;
  time: number;
}
export interface TopTrader {
  address: string;
  profit: number;
  cost: number;
  trades: number;
  author: Author;
}

export interface Author {
  address: string;
  handle: string | null;
  name: string | null;
  /** Changes with every new picture; null if there is none. */
  avatar: number | null;
}
export interface Profile extends Author {
  bio: string;
  /** Unix seconds; null for a wallet that has never signed in. */
  joined: number | null;
  followers: number;
  following: number;
  posts: number;
  isFollowed: boolean;
}
export interface Me extends Profile {
  unread: number;
  isModerator: boolean;
}
export interface Post {
  id: number;
  author: Author;
  text: string;
  result: TradeResult | null;
  time: number;
  replyTo: { id: number; author: Author } | null;
  replies: number;
  likes: number;
  isLiked: boolean;
}
export interface Thread {
  post: Post;
  parents: Post[];
  replies: Post[];
}
export interface Notification {
  kind: "reply" | "like" | "follow" | "mention";
  author: Author;
  post: Post | null;
  time: number;
  isNew: boolean;
}
export type Feed = "latest" | "following" | "trades" | "reported" | `user:${string}`;

export const MAX_POST = 500;
export const MAX_NAME = 40;
export const MAX_BIO = 200;
export const HANDLE = /^[a-z0-9_]{3,20}$/;

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function call<T>(
  token: string | null,
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: object,
): Promise<T> {
  if (!BASE) throw new ApiError(0, "This site has no API configured.");
  let response: Response;
  try {
    response = await fetch(BASE + path, {
      method,
      headers: {
        ...(token && { authorization: `Bearer ${token}` }),
        ...(body && { "content-type": "application/json" }),
      },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "The MoonSwap server cannot be reached right now.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(response.status, data.error ?? "Something went wrong.");
  return data as T;
}

export const avatarUrl = ({ address, avatar }: Author) =>
  avatar === null ? null : `${BASE}/users/${address}/avatar?v=${avatar}`;
export const shortAddress = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;
export const displayName = (a: Author) => a.name ?? shortAddress(a.address);
