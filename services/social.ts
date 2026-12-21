// Profiles, posts, likes and follows. A profile belongs to a wallet: signing in means
// signing a text message with it, which costs nothing and cannot move funds.
import { PublicKey } from "@solana/web3.js";
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import {
  HANDLE,
  MAX_BIO,
  MAX_NAME,
  MAX_POST,
  type Author,
  type Me,
  type Notification,
  type Post,
  type Profile,
  type Thread,
} from "../app/src/lib/social.ts";
import { db } from "./db.ts";
import { HttpError, limit } from "./http.ts";
import { results } from "./market.ts";

const PAGE = 20;
const CHALLENGE_SECS = 300;
const SESSION_SECS = 30 * 86_400;
const MAX_AVATAR_BYTES = 60_000;
const RESERVED = new Set("admin administrator moonswap msw official support team mod moderator help staff".split(" "));
const MODERATORS = new Set((process.env.MODERATORS ?? "").split(",").filter(Boolean));

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    address TEXT PRIMARY KEY,
    handle TEXT UNIQUE,
    name TEXT,
    bio TEXT NOT NULL DEFAULT '',
    avatar BLOB,
    avatar_version INTEGER,
    joined INTEGER NOT NULL,
    seen INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    address TEXT NOT NULL REFERENCES users,
    expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    author TEXT NOT NULL REFERENCES users,
    text TEXT NOT NULL,
    result TEXT,
    reply_to INTEGER REFERENCES posts,
    time INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS posts_by_author ON posts (author);
  CREATE INDEX IF NOT EXISTS posts_by_parent ON posts (reply_to);
  CREATE TABLE IF NOT EXISTS mentions (
    post INTEGER NOT NULL REFERENCES posts,
    user TEXT NOT NULL REFERENCES users,
    PRIMARY KEY (user, post)
  );
  CREATE TABLE IF NOT EXISTS likes (
    post INTEGER NOT NULL REFERENCES posts,
    user TEXT NOT NULL REFERENCES users,
    time INTEGER NOT NULL,
    PRIMARY KEY (post, user)
  );
  CREATE TABLE IF NOT EXISTS follows (
    follower TEXT NOT NULL REFERENCES users,
    followed TEXT NOT NULL REFERENCES users,
    time INTEGER NOT NULL,
    PRIMARY KEY (follower, followed)
  );
  CREATE INDEX IF NOT EXISTS follows_by_followed ON follows (followed);
  CREATE TABLE IF NOT EXISTS reports (
    post INTEGER NOT NULL REFERENCES posts,
    user TEXT NOT NULL REFERENCES users,
    time INTEGER NOT NULL,
    PRIMARY KEY (post, user)
  );
`);

const now = () => Math.floor(Date.now() / 1000);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const count = (sql: string, ...args: (string | number)[]) =>
  Number(db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...args)!.n);

// --- signing in ---------------------------------------------------------------

const challenges = new Map<string, { address: string; message: string; expires: number }>();

/** Text in the "Sign-In with Solana" format, whose domain wallets check for the user. */
export function challenge(address: string, origin: string) {
  requireAddress(address);
  for (const [nonce, c] of challenges) if (c.expires < now()) challenges.delete(nonce);
  if (challenges.size > 10_000) throw new HttpError(503, "Too many sign-ins, try again shortly.");
  const nonce = randomBytes(16).toString("hex");
  const message = [
    `${new URL(origin).host} wants you to sign in with your Solana account:`,
    address,
    "",
    "Sign in to your MoonSwap profile. This is not a transaction and costs nothing.",
    "",
    `URI: ${origin}`,
    "Version: 1",
    `Nonce: ${nonce}`,
    `Issued At: ${new Date().toISOString()}`,
  ].join("\n");
  challenges.set(nonce, { address, message, expires: now() + CHALLENGE_SECS });
  return { nonce, message };
}

const ED25519_DER = Buffer.from("302a300506032b6570032100", "hex");

export function signIn(nonce: unknown, signature: unknown) {
  const entry = challenges.get(String(nonce));
  challenges.delete(String(nonce)); // works once
  if (!entry || entry.expires < now()) throw new HttpError(400, "Sign-in expired, try again.");
  const key = createPublicKey({
    key: Buffer.concat([ED25519_DER, new PublicKey(entry.address).toBuffer()]),
    format: "der",
    type: "spki",
  });
  const bytes = Buffer.from(String(signature), "base64");
  if (bytes.length !== 64 || !verify(null, Buffer.from(entry.message), key, bytes))
    throw new HttpError(401, "The signature does not match this wallet.");

  db.prepare("INSERT OR IGNORE INTO users (address, joined, seen) VALUES (?, ?, ?)").run(
    entry.address,
    now(),
    now(),
  );
  db.prepare("DELETE FROM sessions WHERE expires < ?").run(now());
  const token = randomBytes(32).toString("hex");
  // Only the hash is stored, so a leaked database does not contain usable sessions.
  db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(
    hash(token),
    entry.address,
    now() + SESSION_SECS,
  );
  return { token };
}

export const signOut = (token: string) =>
  void db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hash(token));

export const userOf = (token: string) =>
  db
    .prepare("SELECT address FROM sessions WHERE token_hash = ? AND expires >= ?")
    .get(hash(token), now())?.address as string | undefined;

// --- profiles -----------------------------------------------------------------

function requireAddress(address: string) {
  try {
    if (new PublicKey(address).toBase58() === address) return;
  } catch {
    // falls through
  }
  throw new HttpError(400, "Not a Solana address.");
}

const author = (address: string): Author => {
  const u = db
    .prepare("SELECT handle, name, avatar_version FROM users WHERE address = ?")
    .get(address);
  return {
    address,
    handle: (u?.handle as string | null) ?? null,
    name: (u?.name as string | null) ?? null,
    avatar: (u?.avatar_version as number | null) ?? null,
  };
};

/** `id` is an address or a handle. Wallets without a profile are shown with their trades. */
export function profile(id: string, viewer?: string): Profile {
  const byHandle = db.prepare("SELECT address FROM users WHERE handle = ?").get(id.toLowerCase());
  const address = (byHandle?.address as string | undefined) ?? id;
  if (!byHandle) {
    if (HANDLE.test(id.toLowerCase())) throw new HttpError(404, "This user does not exist.");
    requireAddress(address);
  }
  const u = db.prepare("SELECT bio, joined FROM users WHERE address = ?").get(address);
  return {
    ...author(address),
    bio: String(u?.bio ?? ""),
    joined: (u?.joined as number | undefined) ?? null,
    followers: count("follows WHERE followed = ?", address),
    following: count("follows WHERE follower = ?", address),
    posts: count("posts WHERE author = ? AND deleted = 0", address),
    isFollowed: count("follows WHERE follower = ? AND followed = ?", viewer ?? "", address) > 0,
  };
}

export function me(address: string): Me {
  const seen = Number(db.prepare("SELECT seen FROM users WHERE address = ?").get(address)!.seen);
  const unread = Number(
    db.prepare(`SELECT COUNT(*) AS n FROM (${EVENTS}) WHERE time > $seen`).get({
      $me: address,
      $seen: seen,
    })!.n,
  );
  return { ...profile(address), unread, isModerator: MODERATORS.has(address) };
}

/**
 * Removes control characters and those that reverse or hide text, which are used to fake
 * names. Emoji need the zero-width joiner, so that one stays.
 */
const clean = (value: unknown) =>
  (typeof value === "string" ? value : "")
    .normalize("NFC")
    .replace(/[\p{Cc}\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu, (c) =>
      c === "\n" ? c : "",
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
const length = (text: string) => [...text].length;

export function updateProfile(
  address: string,
  body: { handle?: unknown; name?: unknown; bio?: unknown; avatar?: unknown },
) {
  const handle = clean(body.handle).toLowerCase() || null;
  const name = clean(body.name).replace(/\s+/g, " ") || null;
  const bio = clean(body.bio);
  if (handle && !HANDLE.test(handle))
    throw new HttpError(400, "Usernames have 3 to 20 letters, digits or underscores.");
  if (length(name ?? "") > MAX_NAME) throw new HttpError(400, "The name is too long.");
  if (length(bio) > MAX_BIO) throw new HttpError(400, "The bio is too long.");
  const owner = handle && db.prepare("SELECT address FROM users WHERE handle = ?").get(handle);
  if ((handle && RESERVED.has(handle)) || (owner && owner.address !== address))
    throw new HttpError(409, "This username is taken.");
  db.prepare("UPDATE users SET handle = ?, name = ?, bio = ? WHERE address = ?").run(
    handle,
    name,
    bio,
    address,
  );
  // undefined keeps the picture, null removes it.
  if (body.avatar === null)
    db.prepare("UPDATE users SET avatar = NULL, avatar_version = NULL WHERE address = ?").run(
      address,
    );
  else if (body.avatar !== undefined) {
    const image = Buffer.from(String(body.avatar), "base64");
    const isJpeg = image.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    if (!isJpeg || image.length > MAX_AVATAR_BYTES)
      throw new HttpError(400, "The picture cannot be used.");
    db.prepare("UPDATE users SET avatar = ?, avatar_version = ? WHERE address = ?").run(
      image,
      Date.now(),
      address,
    );
  }
  return me(address);
}

/** Erases everything the user has written or uploaded. On-chain trades are not affected. */
export function deleteProfile(address: string) {
  db.exec("BEGIN");
  try {
    for (const sql of [
      "DELETE FROM mentions WHERE user = $me OR post IN (SELECT id FROM posts WHERE author = $me)",
      "DELETE FROM likes WHERE user = $me OR post IN (SELECT id FROM posts WHERE author = $me)",
      "DELETE FROM reports WHERE user = $me OR post IN (SELECT id FROM posts WHERE author = $me)",
      "DELETE FROM follows WHERE follower = $me OR followed = $me",
      "DELETE FROM sessions WHERE address = $me",
      // The empty rows stay, so that replies of others keep their place.
      "UPDATE posts SET deleted = 1, text = '', result = NULL WHERE author = $me",
      `UPDATE users SET handle = NULL, name = NULL, bio = '', avatar = NULL, avatar_version = NULL
         WHERE address = $me`,
    ])
      db.prepare(sql).run({ $me: address });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function avatar(address: string): Uint8Array {
  const image = db.prepare("SELECT avatar FROM users WHERE address = ?").get(address)?.avatar;
  if (!image) throw new HttpError(404, "No picture.");
  return image as Uint8Array;
}

export function follow(address: string, target: string, isFollowing: boolean) {
  if (address === target) throw new HttpError(400, "You cannot follow yourself.");
  if (!isFollowing) {
    db.prepare("DELETE FROM follows WHERE follower = ? AND followed = ?").run(address, target);
    return;
  }
  if (!count("users WHERE address = ?", target))
    throw new HttpError(404, "This wallet has no profile yet.");
  db.prepare("INSERT OR IGNORE INTO follows VALUES (?, ?, ?)").run(address, target, now());
}

// --- posts --------------------------------------------------------------------

type Row = Record<string, unknown>;

function toPost(row: Row, viewer = ""): Post {
  const id = Number(row.id);
  const parent = row.reply_to
    ? db.prepare("SELECT author FROM posts WHERE id = ?").get(Number(row.reply_to))
    : null;
  return {
    id,
    author: author(String(row.author)),
    text: String(row.text),
    result: row.result ? JSON.parse(String(row.result)) : null,
    time: Number(row.time),
    replyTo: parent
      ? { id: Number(row.reply_to), author: author(String(parent.author)) }
      : null,
    replies: count("posts WHERE reply_to = ? AND deleted = 0", id),
    likes: count("likes WHERE post = ?", id),
    isLiked: count("likes WHERE post = ? AND user = ?", id, viewer) > 0,
  };
}

function find(id: number, viewer?: string): Post {
  const row = db.prepare("SELECT * FROM posts WHERE id = ? AND deleted = 0").get(id);
  if (!row) throw new HttpError(404, "This post does not exist.");
  return toPost(row, viewer);
}

/** One page, newest first; continue with the smallest id as `before`. */
export function feed(name: string, before: number, viewer?: string): Post[] {
  const page = (condition: string, ...args: string[]) =>
    db
      .prepare(
        `SELECT * FROM posts WHERE deleted = 0 AND id < ? AND ${condition}
         ORDER BY id DESC LIMIT ${PAGE}`,
      )
      .all(before, ...args)
      .map((row) => toPost(row, viewer));
  if (name === "latest") return page("reply_to IS NULL");
  if (name === "trades") return page("result IS NOT NULL");
  if (name.startsWith("user:")) return page("author = ?", name.slice(5));
  if (!viewer) throw new HttpError(401, "Sign in first.");
  if (name === "following")
    return page(
      `reply_to IS NULL
       AND (author = ? OR author IN (SELECT followed FROM follows WHERE follower = ?))`,
      viewer,
      viewer,
    );
  if (name === "reported" && MODERATORS.has(viewer))
    return page("id IN (SELECT post FROM reports)");
  throw new HttpError(404, "Unknown feed.");
}

export function thread(id: number, viewer?: string): Thread {
  const post = find(id, viewer);
  const parents: Post[] = [];
  for (let up = post.replyTo; up && parents.length < 20; up = parents[0]!.replyTo) {
    const row = db.prepare("SELECT * FROM posts WHERE id = ?").get(up.id)!;
    const parent = toPost(row, viewer);
    // The conversation stays readable, the removed words do not.
    parents.unshift(row.deleted ? { ...parent, text: "This post was removed.", result: null } : parent);
  }
  const replies = db
    .prepare("SELECT * FROM posts WHERE reply_to = ? AND deleted = 0 ORDER BY id LIMIT 200")
    .all(id)
    .map((row) => toPost(row, viewer));
  return { post, parents, replies };
}

export function createPost(
  address: string,
  body: { text?: unknown; replyTo?: unknown; result?: unknown },
): Post {
  limit(`post ${address}`, 10, 300);
  const text = clean(body.text);
  if (length(text) > MAX_POST) throw new HttpError(400, "The post is too long.");
  // The client only names a trade. The numbers always come from the blockchain, and
  // everybody can share only their own.
  const result = body.result ? results(address).find((r) => r.key === body.result) : null;
  if (result === undefined) throw new HttpError(400, "This trade was not found in your history.");
  if (!text && !result) throw new HttpError(400, "Write something first.");
  const parent = body.replyTo ? find(Number(body.replyTo)).id : null;
  const { lastInsertRowid } = db
    .prepare("INSERT INTO posts (author, text, result, reply_to, time) VALUES (?, ?, ?, ?, ?)")
    .run(address, text, result ? JSON.stringify(result) : null, parent, now());
  const id = Number(lastInsertRowid);
  const handles = new Set([...text.matchAll(/@(\w{3,20})/g)].map((m) => m[1]!.toLowerCase()));
  for (const handle of [...handles].slice(0, 10))
    db.prepare(
      "INSERT INTO mentions SELECT ?, address FROM users WHERE handle = ? AND address <> ?",
    ).run(id, handle, address);
  return find(id, address);
}

export function deletePost(address: string, id: number) {
  const { author } = find(id);
  if (author.address !== address && !MODERATORS.has(address))
    throw new HttpError(403, "This is not your post.");
  db.prepare("UPDATE posts SET deleted = 1, text = '', result = NULL WHERE id = ?").run(id);
}

export function like(address: string, id: number, isLiked: boolean) {
  find(id);
  if (isLiked)
    db.prepare("INSERT OR IGNORE INTO likes VALUES (?, ?, ?)").run(id, address, now());
  else db.prepare("DELETE FROM likes WHERE post = ? AND user = ?").run(id, address);
}

export function report(address: string, id: number) {
  find(id);
  db.prepare("INSERT OR IGNORE INTO reports VALUES (?, ?, ?)").run(id, address, now());
}

/** What others did that concerns `$me`. A reply that also mentions counts once. */
const EVENTS = `
  SELECT 'reply' AS kind, p.author AS user, p.id AS post, p.time AS time
    FROM posts p JOIN posts mine ON p.reply_to = mine.id
    WHERE mine.author = $me AND p.author <> $me AND p.deleted = 0
  UNION ALL
  SELECT 'mention', p.author, p.id, p.time FROM mentions m JOIN posts p ON p.id = m.post
    WHERE m.user = $me AND p.deleted = 0
      AND NOT EXISTS (SELECT 1 FROM posts mine WHERE mine.id = p.reply_to AND mine.author = $me)
  UNION ALL
  SELECT 'like', l.user, l.post, l.time FROM likes l JOIN posts p ON p.id = l.post
    WHERE p.author = $me AND l.user <> $me AND p.deleted = 0
  UNION ALL
  SELECT 'follow', follower, NULL, time FROM follows WHERE followed = $me`;

export function notifications(address: string): Notification[] {
  const seen = Number(db.prepare("SELECT seen FROM users WHERE address = ?").get(address)!.seen);
  const rows = db.prepare(`${EVENTS} ORDER BY time DESC LIMIT 50`).all({ $me: address });
  db.prepare("UPDATE users SET seen = ? WHERE address = ?").run(now(), address);
  return rows.map((r) => ({
    kind: r.kind as Notification["kind"],
    author: author(String(r.user)),
    post: r.post ? find(Number(r.post), address) : null,
    time: Number(r.time),
    isNew: Number(r.time) > seen,
  }));
}
