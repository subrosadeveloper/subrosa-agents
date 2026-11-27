// Enclave service entry point: `bun run enclave`. Config is validated before anything else (R11, R12).
import { brand } from "../../../sdk/src/brands/active";
import { HyperliquidAdapter } from "../venues/hyperliquid";
import { HL_VENUE_DEX } from "../../../sdk/src/policy";
import { buildApi, httpConfirmer, sealTokenHashes } from "./api";
import { loadDbip } from "../region/dbip";
import { ConfigError, loadConfig, regionCanOpen, type EnclaveConfig } from "./config";
import type { EngineConfig } from "./engine";
import { bindReplay, ReplayLog } from "./replay";
import { bindRunner, Runner, type AdapterFactory, type KillSwitch } from "./runner";
import { DstackClient, DstackSealer, fromUtf8, type Sealer } from "./sealer";
import { KeyVault, type VenueSigner } from "./vault";
import { OldLayoutError } from "./seats";
import { enclaveFeeds } from "../prices";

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
  // refuses to start on the sealed layout of the build before seats (no migration): the error names what it found
  const vault = await KeyVault.open(sealer, { nowMs: clock(), nMax: c.ENCLAVE_SEATS_MAX, logLine: (s) => console.log(s) });
  const log = new ReplayLog(sealer, c.ENCLAVE_DATA_DIR);
  const kill: KillSwitch = { global: false, masters: new Set() };
  if (await sealer.has("config/kill")) { const k = JSON.parse(fromUtf8(await sealer.unseal("config/kill"))); kill.global = !!k.global; kill.masters = new Set(k.masters); }
  const adapters: AdapterFactory = (masterId, venue, signer, rec) => {
    // ENCLAVE_HL_DEX names the trade.xyz dex (D26: the testnet stand-in); core and Kinetiq use their fixed dexes
    if (venue === "hl-tradexyz") return new HyperliquidAdapter({ net, dex: c.ENCLAVE_HL_DEX, master: masterId as `0x${string}`, agent: signer as VenueSigner });
    if (venue in HL_VENUE_DEX) return new HyperliquidAdapter({ net, dex: HL_VENUE_DEX[venue], master: masterId as `0x${string}`, agent: signer as VenueSigner }, venue);
    throw new Error(`no adapter for ${venue}`);
  };
  const prices = enclaveFeeds(env, net, log, clock); // todo 19: the runner's only price input
  const runner = await Runner.open({ vault, log, sealer, kill, config: engineConfig(), adapters, network: net, feeds: prices.feeds,
    logLine: (s) => console.log(s) });
  bindRunner(runner);
  bindReplay(log, runner.seedKeyForReplay);
  const dstack = c.ENCLAVE_SEALER === "dstack" ? new DstackClient() : null;
  const composeHash = async () => (dstack ? (await dstack.info()).composeHash : "dev-unmeasured");
  const app = buildApi({ corsOrigins: c.ENCLAVE_CORS_ORIGINS, vault, runner, sealer, network: net, version: c.ENCLAVE_VERSION, composeHash, confirm: httpConfirmer(net), allowedVenues: c.ENCLAVE_VENUES, now: clock,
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
  // The reaper, the area's only timer: once a minute, at most 256 seats a run from a saved cursor, never inside a
  // request. A seat goes 7 days after its last agent expired; while the enclave is full, also when the runner's venue
  // read shows its accounts dead (D38). It never touches an exit: exits do not pass through the enclave.
  let upkeepBusy = false;
  const upkeep = setInterval(async () => {
    if (upkeepBusy) return;
    upkeepBusy = true;
    try { await vault.seats.reap(clock, { dead: (m) => runner.venueDead(m, clock()), onRemoved: (m) => runner.drop(m) }); }
    catch { console.log("seat reaper failed"); } finally { upkeepBusy = false; }
  }, 60_000);
  console.log(`enclave up net=${net} sealer=${sealer.kind} port=${server?.port ?? "-"} jobs=${c.ENCLAVE_JOBS.join(",")}`);
  return { app, runner, server, stop: () => { if (timer) clearInterval(timer); clearInterval(upkeep); prices.stop(); server?.stop(true); } };
}

if (import.meta.main) {
  start().catch((e) => {
    console.error(e instanceof ConfigError || e instanceof OldLayoutError ? `refusing to start: ${e.message}` : "refusing to start: startup error");
    process.exit(1);
  });
}
