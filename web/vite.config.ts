/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

// The sdk sits outside web/, so its viem imports resolve to this package's copy (one viem in the bundle, any checkout layout).
const viem = (p: string) => fileURLToPath(new URL(`./node_modules/viem${p}`, import.meta.url));

// The vendor chunk holds only the packages the app loads up front: a package reached only through an import() (the
// WalletConnect code, loaded on its button) stays in that import's own chunks, so the first load does not grow.
type Info = { isEntry: boolean; importers: readonly string[] } | null;
const eager = new Map<string, boolean>();
function isEager(id: string, info: (id: string) => Info): boolean {
  const known = eager.get(id);
  if (known !== undefined) return known;
  eager.set(id, false); // a cycle on the way is not a static path to the entry
  const m = info(id);
  const yes = !!m && (m.isEntry || m.importers.some((i) => isEager(i, info)));
  eager.set(id, yes);
  return yes;
}

const nodeWebStorageOff = Number(process.versions.node.split(".")[0]) >= 25 ? ["--no-experimental-webstorage"] : [];

export default defineConfig({
  plugins: [react()],
  resolve: { alias: [{ find: /^viem$/, replacement: viem("/_esm/index.js") }, { find: /^viem\/accounts$/, replacement: viem("/_esm/accounts/index.js") }] },
  // Served inside the site build (site/scripts/merge-app.sh): app chunks live under /app-assets so they never meet the site's /assets.
  build: { assetsDir: "app-assets", modulePreload: { polyfill: false }, rollupOptions: { output: {
    manualChunks: (id, { getModuleInfo }) => (id.includes("node_modules") && isEager(id, getModuleInfo) ? "vendor" : undefined),
    // lazy chunks made only of third-party code are named vendor-* too, so tests/dist.banned.test.ts can tell our copy from theirs
    chunkFileNames: (c) => (c.moduleIds.length && c.moduleIds.every((m) => m.includes("node_modules")) && c.name !== "vendor" ? "app-assets/vendor-[name]-[hash].js" : "app-assets/[name]-[hash].js"),
  } } },
  server: { fs: { allow: [".."] } },
  // Node 25+ ships a global localStorage that shadows jsdom's (and keeps nothing without a file): turn it off so the
  // tests see jsdom's working storage on every Node, as the browser has it.
  test: { poolOptions: { forks: { execArgv: nodeWebStorageOff } }, environment: "jsdom", setupFiles: ["./src/setup.ts"], globals: true, css: false, testTimeout: 30_000, exclude: ["node_modules/**", "dist*/**", "e2e/**"] },
});
