// Price history, profiles and posts for the app.
//   RPC_URL=... PORT=8787 DB=moonswap.db APP_ORIGIN=https://... npm run api
import { createServer, type IncomingMessage } from "node:http";
import type { TopTrader } from "../app/src/lib/social.ts";
import { RPC_URL } from "./db.ts";
import { HttpError, limit, readJson } from "./http.ts";
import * as market from "./market.ts";
import * as social from "./social.ts";

const PORT = Number(process.env.PORT ?? 8787);
/** Address of the app. Sign-in messages are only issued for it. */
const ORIGINS = process.env.APP_ORIGIN?.split(",");
/** Set to 1 behind a reverse proxy, so that rate limits see the real client address. */
const TRUST_PROXY = process.env.TRUST_PROXY === "1";
const DAY = 86_400;

const isAllowedOrigin = (origin: string) =>
  ORIGINS ? ORIGINS.includes(origin) : /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

async function handle(request: IncomingMessage): Promise<unknown> {
  const url = new URL(request.url ?? "/", "http://localhost");
  const query = (name: string) => url.searchParams.get(name) ?? "";
  const ip =
    (TRUST_PROXY && String(request.headers["x-forwarded-for"] ?? "").split(",").at(-1)?.trim()) ||
    String(request.socket.remoteAddress);
  const token = /^Bearer (\w+)$/.exec(request.headers.authorization ?? "")?.[1];
  const viewer = token ? social.userOf(token) : undefined;
  const [, root = "", id = "", action = ""] = url.pathname.split("/");
  const route = `${request.method} /${[root, id && ":id", action].filter(Boolean).join("/")}`;
  const user = () => {
    if (!viewer) throw new HttpError(401, "Sign in first.");
    if (request.method !== "GET") limit(`write ${viewer}`, 100, 300);
    return viewer;
  };

  switch (route) {
    case "GET /candles": {
      const interval = Number(query("interval"));
      if (!Number.isInteger(interval) || interval < 15 || interval > 7 * DAY)
        throw new HttpError(400, "Invalid interval.");
      return market.candles(query("pool"), interval);
    }
    case "GET /trades":
      return query("trader")
        ? market.trades("trader", query("trader"))
        : market.trades("pool", query("pool"));
    case "GET /stats":
      return market.stats();
    case "GET /results":
      return market.results(query("owner")).slice(0, 50);
    case "GET /top":
      return market
        .topTraders()
        .map((t): TopTrader => ({ ...t, author: social.profile(t.address) }));

    case "POST /challenge": {
      limit(`challenge ${ip}`, 30, 300);
      const origin = request.headers.origin ?? "";
      if (!isAllowedOrigin(origin)) throw new HttpError(403, "Unknown site (APP_ORIGIN).");
      return social.challenge(String((await readJson(request)).address), origin);
    }
    case "POST /session": {
      limit(`session ${ip}`, 30, 300);
      const { nonce, signature } = await readJson(request);
      return social.signIn(nonce, signature);
    }
    case "DELETE /session":
      if (token) social.signOut(token);
      return {};
    case "GET /me":
      return social.me(user());
    case "PUT /me":
      return social.updateProfile(user(), await readJson(request));
    case "DELETE /me":
      social.deleteProfile(user());
      return {};
    case "GET /notifications":
      return social.notifications(user());

    case "GET /users/:id":
      return social.profile(id, viewer);
    case "GET /users/:id/avatar":
      return social.avatar(id);
    case "PUT /users/:id/follow":
    case "DELETE /users/:id/follow":
      social.follow(user(), id, request.method === "PUT");
      return {};

    case "GET /posts":
      return social.feed(query("feed"), Number(query("before")) || 2 ** 52, viewer);
    case "POST /posts":
      return social.createPost(user(), await readJson(request));
    case "GET /posts/:id":
      return social.thread(Number(id), viewer);
    case "DELETE /posts/:id":
      social.deletePost(user(), Number(id));
      return {};
    case "PUT /posts/:id/like":
    case "DELETE /posts/:id/like":
      social.like(user(), Number(id), request.method === "PUT");
      return {};
    case "POST /posts/:id/report":
      social.report(user(), Number(id));
      return {};
  }
  throw new HttpError(404, "Not found.");
}

createServer(async (request, response) => {
  // Open to every site: nothing here depends on cookies, only on the token in the header.
  const headers = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-allow-methods": "GET, POST, PUT, DELETE",
    "access-control-max-age": "600",
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
  };
  if (request.method === "OPTIONS") return void response.writeHead(204, headers).end();
  const json = { ...headers, "content-type": "application/json" };
  try {
    const body = await handle(request);
    if (body instanceof Uint8Array) {
      // The address of a picture contains its version, so it never changes.
      const image = { "content-type": "image/jpeg", "cache-control": "public, max-age=31536000" };
      response.writeHead(200, { ...headers, ...image }).end(body);
    } else response.writeHead(200, json).end(JSON.stringify(body));
  } catch (error) {
    const known = error instanceof HttpError;
    if (!known) console.error(error);
    response
      .writeHead(known ? error.status : 500, json)
      .end(JSON.stringify({ error: known ? error.message : "Something went wrong." }));
  }
}).listen(PORT, () => console.log(`API: http://localhost:${PORT} (RPC ${RPC_URL})`));

await market.keepIndexing();
