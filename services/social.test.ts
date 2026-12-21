import { Keypair } from "@solana/web3.js";
import assert from "node:assert/strict";
import { createPrivateKey, sign } from "node:crypto";
import { beforeEach, test } from "node:test";

process.env.DB = ":memory:";
const admin = Keypair.generate();
process.env.MODERATORS = admin.publicKey.toBase58();
const { db } = await import("./db.ts");
const { HttpError } = await import("./http.ts");
const social = await import("./social.ts");

const ORIGIN = "https://moonswap.example";
const POOL = Keypair.generate().publicKey.toBase58();

beforeEach(() => {
  for (const table of ["reports", "likes", "mentions", "follows", "sessions"])
    db.exec(`DELETE FROM ${table}`);
  db.exec("UPDATE posts SET reply_to = NULL; DELETE FROM posts; DELETE FROM users;");
  db.exec("DELETE FROM trades; DELETE FROM closed_positions;");
});

function signature(wallet: Keypair, message: string) {
  const der = Buffer.from("302e020100300506032b657004220420", "hex");
  const key = Buffer.concat([der, wallet.secretKey.subarray(0, 32)]);
  const privateKey = createPrivateKey({ key, format: "der", type: "pkcs8" });
  return sign(null, Buffer.from(message), privateKey).toString("base64");
}
function user(handle?: string, wallet = Keypair.generate()) {
  const address = wallet.publicKey.toBase58();
  const { nonce, message } = social.challenge(address, ORIGIN);
  const { token } = social.signIn(nonce, signature(wallet, message));
  if (handle) social.updateProfile(address, { handle });
  return { wallet, address, token };
}
const fails = (status: number, action: () => unknown) =>
  assert.throws(action, (e) => e instanceof HttpError && e.status === status);

function closed(owner: string, position: string, collateral: number, payout: number) {
  db.prepare("INSERT INTO closed_positions VALUES (?, ?, ?, 1, 0, ?, ?, 3, 1, 4, 1, 1, ?)").run(
    position,
    POOL,
    owner,
    collateral,
    payout,
    Math.floor(Date.now() / 1000),
  );
}
let tradeId = 0;
function spot(owner: string, isBuy: boolean, tokens: number, sol: number) {
  db.prepare(
    `INSERT INTO trades (signature, event, pool, trader, kind, is_buy, sol, tokens, price, time)
     VALUES (?, 0, ?, ?, 'swap', ?, ?, ?, 1, ?)`,
  ).run(`sig${++tradeId}`, POOL, owner, isBuy ? 1 : 0, String(sol), String(tokens), tradeId);
}

test("signing in needs the wallet's signature of a fresh message", () => {
  const { wallet, address, token } = user();
  assert.equal(social.userOf(token), address);
  assert.equal(social.userOf("0".repeat(64)), undefined);
  assert(!JSON.stringify(db.prepare("SELECT * FROM sessions").all()).includes(token));

  const first = social.challenge(address, ORIGIN);
  assert(first.message.startsWith("moonswap.example wants you to sign in"));
  const signed = signature(wallet, first.message);
  social.signIn(first.nonce, signed);
  fails(400, () => social.signIn(first.nonce, signed)); // used
  const second = social.challenge(address, ORIGIN);
  fails(401, () => social.signIn(second.nonce, signed)); // signature of another message
  const third = social.challenge(address, ORIGIN);
  fails(401, () => social.signIn(third.nonce, signature(Keypair.generate(), third.message)));
  fails(400, () => social.challenge("not-an-address", ORIGIN));

  social.signOut(token);
  assert.equal(social.userOf(token), undefined);
});

test("sessions expire", () => {
  const { token } = user();
  db.exec("UPDATE sessions SET expires = 1");
  assert.equal(social.userOf(token), undefined);
});

test("profiles", () => {
  const [a, b] = [user("luna"), user()];
  fails(409, () => social.updateProfile(b.address, { handle: "Luna" }));
  fails(409, () => social.updateProfile(b.address, { handle: "moonswap" }));
  fails(400, () => social.updateProfile(b.address, { handle: "a b" }));
  fails(400, () => social.updateProfile(b.address, { bio: "x".repeat(201) }));
  const saved = social.updateProfile(b.address, { handle: "sol", name: " A\u202eB\n " });
  assert.deepEqual([saved.handle, saved.name], ["sol", "AB"]);
  assert.equal(social.profile("LUNA").address, a.address);
  fails(404, () => social.profile("nobody"));
  // Wallets that never signed in still have a page.
  assert.equal(social.profile(Keypair.generate().publicKey.toBase58()).joined, null);

  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString("base64");
  assert(social.updateProfile(a.address, { handle: "luna", avatar: jpeg }).avatar);
  assert(social.updateProfile(a.address, { handle: "luna" }).avatar, "picture is kept");
  const svg = Buffer.from("<svg onload=alert(1)>").toString("base64");
  fails(400, () => social.updateProfile(a.address, { handle: "luna", avatar: svg }));
  assert.equal(social.updateProfile(a.address, { handle: "luna", avatar: null }).avatar, null);
});

test("posts, replies, likes and follows", () => {
  const [a, b, c] = [user("luna"), user("terra"), user()];
  const post = social.createPost(a.address, { text: "gm" });
  const reply = social.createPost(b.address, { text: "gm @luna", replyTo: post.id });
  social.createPost(c.address, { text: "look, @luna and @terra" });
  social.like(b.address, post.id, true);
  social.like(b.address, post.id, true);
  social.follow(b.address, a.address, true);
  fails(400, () => social.follow(a.address, a.address, true));
  fails(404, () => social.follow(a.address, POOL, true));

  const thread = social.thread(post.id, b.address);
  assert.deepEqual([thread.post.likes, thread.post.isLiked, thread.post.replies], [1, true, 1]);
  assert.deepEqual(social.thread(reply.id).parents.map((p) => p.id), [post.id]);
  assert.equal(social.feed("latest", 2 ** 52).length, 2, "replies stay in their thread");
  assert.deepEqual(social.feed("following", 2 ** 52, b.address).map((p) => p.id), [post.id]);
  assert.equal(social.feed(`user:${b.address}`, 2 ** 52)[0]!.id, reply.id);
  fails(401, () => social.feed("following", 2 ** 52));
  assert.equal(social.profile("luna", b.address).isFollowed, true);

  // A reply that mentions its receiver counts once.
  assert.deepEqual(
    social.notifications(a.address).map((n) => n.kind).sort(),
    ["follow", "like", "mention", "reply"],
  );
  assert.equal(social.me(a.address).unread, 0);
  social.like(b.address, post.id, false);
  assert.equal(social.thread(post.id).post.likes, 0);
});

test("post limits", () => {
  const { address } = user();
  fails(400, () => social.createPost(address, { text: " \u200b " }));
  fails(400, () => social.createPost(address, { text: "x".repeat(501) }));
  fails(404, () => social.createPost(address, { text: "x", replyTo: 99_999 }));
  const other = user().address;
  for (let i = 0; i < 10; i++) social.createPost(other, { text: "🌕".repeat(500) });
  fails(429, () => social.createPost(other, { text: "one more" }));
});

test("only authors and moderators delete posts", () => {
  const [a, b] = [user(), user()];
  const moderator = user(undefined, admin);
  const first = social.createPost(a.address, { text: "secret" });
  const reply = social.createPost(b.address, { text: "hm", replyTo: first.id });
  fails(403, () => social.deletePost(b.address, first.id));
  social.deletePost(a.address, first.id);
  fails(404, () => social.thread(first.id));
  assert(!JSON.stringify(social.thread(reply.id)).includes("secret"));

  social.report(a.address, reply.id);
  fails(404, () => social.feed("reported", 2 ** 52, a.address));
  assert.equal(social.feed("reported", 2 ** 52, moderator.address).length, 1);
  social.deletePost(moderator.address, reply.id);
  assert.equal(social.feed("reported", 2 ** 52, moderator.address).length, 0);
});

test("shared trades are the user's own and use on-chain numbers", () => {
  const [a, b] = [user(), user()];
  closed(a.address, "p1", 100, 250);
  const forged = { text: "", result: "position:p1", cost: 1, proceeds: 1_000 };
  const post = social.createPost(a.address, forged);
  assert.deepEqual([post.result!.cost, post.result!.proceeds], [100, 250]);
  fails(400, () => social.createPost(b.address, { text: "mine!", result: "position:p1" }));
  fails(400, () => social.createPost(a.address, { result: "position:none" }));
  assert.equal(social.feed("trades", 2 ** 52).length, 1);
});

test("top traders are ranked by their total", async () => {
  const { topTraders } = await import("./market.ts");
  closed("a", "p1", 100, 150);
  closed("a", "p2", 100, 90);
  closed("b", "p3", 100, 200);
  closed("c", "p4", 100, 200);
  closed("c", "p5", 100, 0); // more lost than won
  assert.deepEqual(
    topTraders().map((t) => [t.address, t.profit, t.trades]),
    [["b", 100, 1], ["a", 40, 2]],
  );
});

test("spot results use the average price paid", async () => {
  const { results } = await import("./market.ts");
  const { address } = user();
  spot(address, true, 100, 1_000);
  spot(address, true, 100, 3_000);
  spot(address, false, 50, 1_500);
  const [r] = results(address);
  assert.deepEqual([r!.cost, r!.proceeds], [1_000, 1_500]);
  // More than was ever bought here: the cost is unknown, so nothing is claimed.
  spot(address, false, 1_000, 99_999);
  assert.equal(results(address).length, 1);
});

test("a deleted profile leaves nothing behind", () => {
  const [a, b] = [user("luna"), user("terra")];
  social.updateProfile(a.address, { handle: "luna", bio: "my bio" });
  const post = social.createPost(a.address, { text: "my words" });
  social.createPost(b.address, { text: "hi @luna", replyTo: post.id });
  social.like(a.address, post.id, true);
  social.follow(b.address, a.address, true);
  social.deleteProfile(a.address);
  assert.equal(social.userOf(a.token), undefined);
  fails(404, () => social.profile("luna"));
  const { posts, followers, bio } = social.profile(a.address);
  assert.deepEqual([posts, followers, bio], [0, 0, ""]);
  assert(social.userOf(b.token));
});
