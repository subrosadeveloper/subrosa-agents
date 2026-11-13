// Enclave service entry point: `bun run enclave`. Config is validated before anything else (R11, R12).
import { brand } from "../../../sdk/src/brands/active";
import { HyperliquidAdapter } from "../venues/hyperliquid";
import { ArcusAdapter } from "../venues/arcus";
import { buildApi, httpPoster, sealTokenHashes } from "./api";
import { loadDbip } from "../region/dbip";
import { ConfigError, loadConfig, regionCanOpen, type EnclaveConfig } from "./config";
import type { EngineConfig } from "./engine";
import { bindReplay, ReplayLog } from "./replay";
import { bindRunner, Runner, type AdapterFactory, type KillSwitch } from "./runner";
import { DstackClient, DstackSealer, fromUtf8, type Sealer } from "./sealer";
import { KeyVault, type ArcusVenueSigner, type VenueSigner } from "./vault";
import { enclaveFeeds } from "../prices";
import { AGENT_FORGET_GRACE_MS, DEFAULT_LIMITS, PENDING_SWEEP_GRACE_MS } from "./limits";

const PENDING_TTL_MS = DEFAULT_LIMITS.pendingTtlMs + PENDING_SWEEP_GRACE_MS;

export function engineConfig(): EngineConfig {
  const { venues: _v, ...slice } = brand.exec as typeof brand.exec & { venues?: unknown };
  return { policy: brand.policy, slice: slice as EngineConfig["slice"] };
}

async function makeSealer(c: EnclaveConfig): Promise<Sealer> {
  if (c.ENCLAVE_SEALER === "dstack") return new DstackSealer(c.ENCLAVE_DATA_DIR);
  // the production image deletes sealer-dev.ts, so this import fails there by construction (R13)
  const { DevSealer } = await import("./sealer-dev");
  return new DevSealer(c.ENCLAVE_DATA_DIR);
}

/** `clock` is the one place the enclave reads wall time; everything downstream takes nowMs from it (replay, R4). */
export async function start(env: Record<string, string | undefined> = process.env, clock: () => number = () => Date.now()) {
  const c = loadConfig(env);
  regionCanOpen(c);
  const net = c.NET;
  const sealer = await makeSealer(c);
  await sealTokenHashes(sealer, { operator: c.ENCLAVE_OPERATOR_TOKEN_SHA256, bot: c.ENCLAVE_BOT_TOKEN_SHA256 });
  const vault = await KeyVault.open(sealer, { nowMs: clock(), pendingTtlMs: PENDING_TTL_MS });
  const log = new ReplayLog(sealer, c.ENCLAVE_DATA_DIR);
  const kill: KillSwitch = { global: false, masters: new Set() };
  if (await sealer.has("config/kill")) { const k = JSON.parse(fromUtf8(await sealer.unseal("config/kill"))); kill.global = !!k.global; kill.masters = new Set(k.masters); }
  const adapters: AdapterFactory = (masterId, venue, signer, rec) => {
    if (venue === "hl-tradexyz") return new HyperliquidAdapter({ net, dex: c.ENCLAVE_HL_DEX, master: masterId as `0x${string}`, agent: signer as VenueSigner });
    if (venue === "arcus") return new ArcusAdapter({ net, owner: masterId as `0x${string}`, accountIndex: rec.accountIndex ?? 1, key: signer as ArcusVenueSigner });
    throw new Error(`no adapter for ${venue}`);
  };
  const prices = enclaveFeeds(env, net, log, clock); // todo 19: the runner's only price input
  const runner = await Runner.open({ vault, log, sealer, kill, config: engineConfig(), adapters, network: net, feeds: prices.feeds,
    logLine: (s) => console.log(s) });
  bindRunner(runner);
  bindReplay(log, runner.seedKeyForReplay);
  const dstack = c.ENCLAVE_SEALER === "dstack" ? new DstackClient() : null;
  const composeHash = async () => (dstack ? (await dstack.info()).composeHash : "dev-unmeasured");
  const app = buildApi({ corsOrigins: c.ENCLAVE_CORS_ORIGINS, vault, runner, sealer, network: net, version: c.ENCLAVE_VERSION, composeHash, poster: httpPoster(net), allowedVenues: c.ENCLAVE_VENUES, now: clock,
    trustedProxies: c.REGION_TRUSTED_PROXIES,
    region: { mode: c.REGION_MODE, trustedProxies: c.REGION_TRUSTED_PROXIES, header: c.REGION_COUNTRY_HEADER,
      lookup: c.REGION_MODE === "db" && c.REGION_DBIP_CSV ? loadDbip(c.REGION_DBIP_CSV) : undefined } });
  const server = c.ENCLAVE_JOBS.includes("api") ? Bun.serve({ port: c.ENCLAVE_PORT, hostname: c.ENCLAVE_HOST, fetch: app.fetch, maxRequestBodySize: 64 * 1024 }) : null;
  let timer: ReturnType<typeof setInterval> | null = null;
  if (c.ENCLAVE_JOBS.includes("runner")) {
    let busy = false;
    timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try { await runner.tick(clock()); } catch { console.log("tick failed"); } finally { busy = false; }
    }, c.ENCLAVE_TICK_MS);
  }
  // todo 32: expired pending requests leave the vault every minute even with no traffic; expired approved agents of
  // masters the runner holds nothing for are forgotten once an hour. Neither runs inside a request.
  let upkeepBusy = false, lastForget = 0;
  const upkeep = setInterval(async () => {
    if (upkeepBusy) return;
    upkeepBusy = true;
    try {
      const t = clock();
      await vault.drain(t, PENDING_TTL_MS); // todo 33: the whole backlog, in small batches with the event loop given back between them
      if (t - lastForget >= 3_600_000) { lastForget = t; await vault.forgetExpired(t, AGENT_FORGET_GRACE_MS, (m) => !!runner.master(m)); }
    } catch { console.log("vault upkeep failed"); } finally { upkeepBusy = false; }
  }, 60_000);
  console.log(`enclave up net=${net} sealer=${sealer.kind} port=${server?.port ?? "-"} jobs=${c.ENCLAVE_JOBS.join(",")}`);
  return { app, runner, server, stop: () => { if (timer) clearInterval(timer); clearInterval(upkeep); prices.stop(); server?.stop(true); } };
}

if (import.meta.main) {
  start().catch((e) => {
    console.error(e instanceof ConfigError ? `refusing to start: ${e.message}` : "refusing to start: startup error");
    process.exit(1);
  });
}
