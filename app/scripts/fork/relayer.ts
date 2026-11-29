// Fork-only relayer: the app's real relayer service (app/src/relayer/service.ts) on a local anvil fork.
//   bun app/scripts/fork/relayer.ts <port> <rpcUrl> <factory> <valueToken,...>
// The hot wallet is a fresh random key made in memory here (never written, never printed); the first stdout line is
// its ADDRESS only, so the run script can give it gas with anvil_setBalance. Refuses any RPC but a local chain 31337.
import { join } from "node:path";
import { createRelayer } from "../../../app/src/relayer/service";
import { parseCorsOrigins } from "../../../app/src/cors";

const [portS, rpcUrl, factory, tokens] = process.argv.slice(2);
if (!portS || !rpcUrl || !factory) { console.error("usage: relayer.ts <port> <rpcUrl> <factory> <valueToken,...>"); process.exit(1); }
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(rpcUrl)) { console.error("relayer.ts: local RPC only"); process.exit(1); }
const res = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }) });
const chainId = Number((await res.json()).result);
if (chainId !== 31337) { console.error(`relayer.ts: chain ${chainId} is not 31337`); process.exit(1); }

const appDir = join(import.meta.dir, "../../../app");
const acc = await import(Bun.resolveSync("viem/accounts", appDir));
const account = acc.privateKeyToAccount(acc.generatePrivateKey());
console.log(account.address);

const r = createRelayer({
  rpcUrl, chainId, factory: factory as `0x${string}`, account,
  maxFeeWei: 10_000_000_000n, // 10 gwei: far above the fork's base fee
  region: { mode: "header", trustedProxies: ["127.0.0.1", "::1", "::ffff:127.0.0.1"], header: "cf-ipcountry" },
  valueTokens: (tokens ?? "").split(",").filter(Boolean) as `0x${string}`[],
  pollMs: 500,
  corsOrigins: parseCorsOrigins(process.env.RELAYER_CORS_ORIGINS), // the web app origin, when a browser calls it
});
const server = Bun.serve({
  port: Number(portS), hostname: "127.0.0.1",
  fetch: (req, srv) => r.app.fetch(req, { requestIP: (q: Request) => srv.requestIP(q) }),
});
console.error(`fork relayer listening on :${server.port} chain ${chainId} factory ${factory}`);
