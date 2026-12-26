import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// In production the server delivers page, API and RPC from one address.
const server = process.env.API_URL ?? "http://localhost:8787";

export default defineConfig({
  // The Solana libraries expect Node's Buffer in the browser.
  plugins: [react(), nodePolyfills({ include: ["buffer", "crypto", "stream", "vm", "events"] })],
  build: { chunkSizeWarningLimit: 1500 },
  server: { proxy: { "/api": server, "/rpc": server } },
});
