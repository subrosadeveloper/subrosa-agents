/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

// The sdk sits outside web/, so its viem imports resolve to this package's copy (one viem in the bundle, any checkout layout).
const viem = (p: string) => fileURLToPath(new URL(`./node_modules/viem${p}`, import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: { alias: [{ find: /^viem$/, replacement: viem("/_esm/index.js") }, { find: /^viem\/accounts$/, replacement: viem("/_esm/accounts/index.js") }] },
  build: { modulePreload: { polyfill: false }, rollupOptions: { output: { manualChunks: (id: string) => (id.includes("node_modules") ? "vendor" : undefined) } } },
  server: { fs: { allow: [".."] } },
  test: { environment: "jsdom", setupFiles: ["./src/setup.ts"], globals: true, css: false, testTimeout: 30_000, exclude: ["node_modules/**", "dist*/**", "e2e/**"] },
});
