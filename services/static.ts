// Delivers the built web app.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../app/dist", import.meta.url));
const TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

/** Read once: only what is in this list can ever be requested. */
const files = new Map(
  (existsSync(ROOT) ? readdirSync(ROOT, { recursive: true, withFileTypes: true }) : [])
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return [path.slice(ROOT.length), readFileSync(path)];
    }),
);
if (files.size === 0) console.warn("The web app is not built (npm run build); only the API runs");

export function sendFile(path: string, response: ServerResponse): boolean {
  const name = path === "/" ? "/index.html" : path;
  const content = files.get(name);
  if (!content) return false;
  response
    .writeHead(200, {
      "content-type": TYPES[extname(name)] ?? "application/octet-stream",
      "x-content-type-options": "nosniff",
      // No other site may put this one into a frame and steer clicks.
      "content-security-policy": "frame-ancestors 'none'",
      "referrer-policy": "no-referrer",
      // The names of built files change with their content.
      "cache-control": name.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    })
    .end(content);
  return true;
}
