import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

export default defineConfig({
  // The Solana libraries expect Node's Buffer in the browser.
  plugins: [react(), nodePolyfills({ include: ["buffer", "crypto", "stream", "vm", "events"] })],
  build: { chunkSizeWarningLimit: 1500 },
});
