// Production entry: `bun --env-file=<relayer.env> run relayer`.
// Boot order: env (zod, unknown keys refused) -> factory from generated contracts.json -> RPC chain id must equal
// CHAIN_ID (mismatch exits) -> hot wallet from the Foundry keystore (path + password file, never logged).
import { readFileSync } from "node:fs";
import { EXIT_CONFIG, processEnv, safeConfigSummary } from "../config";
import { createPublicClient, http, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { factoryFor, limitsFrom, parseEnv, type Env } from "../relayer/env";
import { decryptKeystore } from "../relayer/keystore";
import { createRelayer } from "../relayer/service";
import { loadDbip } from "../region/dbip";

function die(msg: string): never {
  console.error(`relayer: ${msg}`);
  process.exit(EXIT_CONFIG);
}

let env: Env;
try { env = parseEnv(processEnv()); } catch (e: any) { die(e.message); }
console.error(`relayer: config ${safeConfigSummary(env)}`);
let factory: Address;
try { factory = factoryFor(env.CHAIN_ID); } catch (e: any) { die(e.message); }

const probe = createPublicClient({ transport: http(env.RELAYER_RPC_URL, { timeout: 3000, retryCount: 0 }) });
async function checkChain(): Promise<boolean> {
  let id: number;
  try { id = await probe.getChainId(); } catch { return false; }
  if (id !== env.CHAIN_ID) die(`RPC chain id ${id} does not match CHAIN_ID ${env.CHAIN_ID}; refusing to start`);
  return true;
}
if (!(await checkChain())) {
  console.error("relayer: RPC unreachable at boot; serving health and metrics, re-checking the chain id every 10 s");
  const t = setInterval(async () => { if (await checkChain()) clearInterval(t); }, 10_000);
}

let account;
if (env.RELAYER_KEYSTORE && env.RELAYER_PASSWORD_FILE) {
  try {
    const pw = readFileSync(env.RELAYER_PASSWORD_FILE, "utf8").replace(/\r?\n$/, "");
    account = privateKeyToAccount(decryptKeystore(readFileSync(env.RELAYER_KEYSTORE, "utf8"), pw));
  } catch (e: any) {
    die(`cannot open the hot-wallet keystore (${String(e?.message ?? "error").replace(/0x[0-9a-fA-F]{40,}/g, "0x…")})`);
  }
} else {
  console.error("relayer: no keystore mounted; requests are checked and queued, nothing is sent (exits answer hint self-submit)");
}

if (!env.RELAYER_VALUE_TOKENS.length) console.error("relayer: RELAYER_VALUE_TOKENS is empty; opens are not relayed (owners open their vaults themselves)");
const alertUrl = env.OPS_ALERT_URL;
const r = createRelayer({
  rpcUrl: env.RELAYER_RPC_URL, chainId: env.CHAIN_ID, factory, account, corsOrigins: env.RELAYER_CORS_ORIGINS,
  maxFeeWei: env.MAX_FEE_GWEI, limits: limitsFrom(env), openQueueMax: env.RELAYER_OPEN_QUEUE_MAX, guideUrl: env.RELAYER_GUIDE_URL,
  valueTokens: env.RELAYER_VALUE_TOKENS,
  region: {
    mode: env.REGION_MODE,
    trustedProxies: env.REGION_TRUSTED_PROXIES.split(",").map((s) => s.trim()).filter(Boolean),
    header: env.REGION_COUNTRY_HEADER,
    lookup: env.REGION_MODE === "db" && env.REGION_DBIP_CSV ? loadDbip(env.REGION_DBIP_CSV) : undefined,
  },
  alert: alertUrl ? (text) => fetch(alertUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) }) : undefined,
});

const server = Bun.serve({
  port: env.RELAYER_PORT,
  hostname: env.RELAYER_HOST,
  maxRequestBodySize: env.RELAYER_BODY_MAX_BYTES, // r1-relayer-03: Bun's default is 128 MB
  fetch: (req, srv) => r.app.fetch(req, { requestIP: (q: Request) => srv.requestIP(q) }),
});
console.log(`relayer listening on :${server.port} chain ${env.CHAIN_ID} factory ${factory}`);
