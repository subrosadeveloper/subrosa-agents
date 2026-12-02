// The dashboard wiring tests (ported from backend/web/test/wiring) and the dashboard data-rule tests. The roadmap
// test runs under bun test (see package.json "test").
import { defineConfig } from "vitest/config";
import path from "node:path";

// Node 25+ ships a global localStorage that shadows jsdom's: turn it off so the tests see jsdom's working storage.
const nodeWebStorageOff = Number(process.versions.node.split(".")[0]) >= 25 ? ["--no-experimental-webstorage"] : [];

export default defineConfig({
  esbuild: { jsx: "automatic" },
  resolve: { alias: [
    { find: /^@\//, replacement: path.resolve(__dirname, "src") + "/" },
    // the sdk sits outside site/: its viem resolves to this package's copy
    { find: /^viem$/, replacement: path.resolve(__dirname, "node_modules/viem/_esm/index.js") },
    { find: /^viem\/accounts$/, replacement: path.resolve(__dirname, "node_modules/viem/_esm/accounts/index.js") },
  ] },
  test: {
    include: ["test/wiring/**/*.test.ts", "test/wiring/**/*.test.tsx", "test/dashboard/**/*.test.tsx", "test/dashboard/**/*.test.ts", "test/home/**/*.test.tsx"],
    environment: "jsdom", setupFiles: ["./test/setup.ts"], globals: true, css: false, testTimeout: 30_000,
    poolOptions: { forks: { execArgv: nodeWebStorageOff } },
  },
});
