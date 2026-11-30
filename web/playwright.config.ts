import { defineConfig } from "@playwright/test";

// A random free-ish port per run; workers inherit it through the environment. Service URLs point at hosts that do not
// exist: every one is answered by the tests' own route mocks, so nothing leaves the machine.
const port = Number(process.env.PW_PORT ?? (process.env.PW_PORT = String(20000 + Math.floor(Math.random() * 20000))));
export const MOCK = { enclave: "http://enclave.e2e.test", relayer: "http://relayer.e2e.test", statements: "http://statements.e2e.test", rpc: "http://rpc.e2e.test", hl: "http://hl.e2e.test" };

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  workers: 1,
  reporter: [["line"]],
  use: { channel: process.env.PW_CHANNEL || undefined, baseURL: `http://127.0.0.1:${port}`, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  webServer: {
    command: `vite build --outDir dist-e2e --emptyOutDir && vite preview --outDir dist-e2e --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      VITE_ENCLAVE_URL: MOCK.enclave, VITE_RELAYER_URL: MOCK.relayer, VITE_STATEMENTS_URL: MOCK.statements,
      VITE_RPC_URL: MOCK.rpc, VITE_HL_API: MOCK.hl, VITE_HL_NETWORK: "mainnet",
      // a made-up Reown project id: the WalletConnect e2e answers the relay and the Reown API with its own mocks
      VITE_WC_PROJECT_ID: "e2e0000000000000000000000000e2e0",
    },
  },
});
