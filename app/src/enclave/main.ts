// Enclave service entry point: `bun run enclave`. Config is validated before anything else (R11, R12).
import { edgeCheck } from "../edge";
import { proposerFromEnv } from "../mandate/proposer";
import { sentenceParserFromEnv } from "../mandate/sentence";
import { bindKeyRole, keyRole } from "./keyroles";
import { brand } from "../../../sdk/src/brands/active";
import { processEnv } from "../config";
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
import { claimReaderFromEnv } from "./claims-env";
import { planGate } from "./subscription";
import { TEMPLATE_IDS } from "../mandate/parse";

export function engineConfig(): EngineConfig {
  const { venues, ...slice } = brand.exec;
  return { policy: brand.policy, slice: slice as EngineConfig["slice"], venues };
}

async function makeSealer(c: EnclaveConfig): Promise<Sealer> {
  if (c.ENCLAVE_SEALER === "dstack") return new DstackSealer(c.ENCLAVE_DATA_DIR);
  // the production image deletes sealer-dev.ts, so this import fails there by construction (R13)
  const { DevSealer } = await import("./sealer-dev");
  return new DevSealer(c.ENCLAVE_DATA_DIR);
}

/** `clock` is the one place the enclave reads wall time; everything downstream takes nowMs from it (replay, R4). */
export async function start(env: Record<string, string | undefined> = processEnv(), clock: () => number = () => Date.now()) {
  const c = loadConfig(env);
  regionCanOpen(c);
  const net = c.NET;
  // the trading container: it may derive the agent root, never the keeper or reporter key (keyroles.ts)
  const sealer = bindKeyRole(await makeSealer(c), keyRole(env.ENCLAVE_KEY_ROLE, "trading"));
  await sealTokenHashes(sealer, { operator: c.ENCLAVE_OPERATOR_TOKEN_SHA256, bot: c.ENCLAVE_BOT_TOKEN_SHA256 });
  // refuses to start on the sealed layout of the build before seats (no migration): the error names what it found
  // D79: the plan gate reads the master's sealed subscription tag and the router's Paid events (claims-env.ts); the
  // per-tag account sets are sealed too (DRV-L2). Unset = no gate. A chain error refuses the opening, never an exit.
  const claims = claimReaderFromEnv(env, sealer);
  const plans = claims ? planGate(brand.plans, TEMPLATE_IDS, claims.read, sealer) : undefined;
  const vault = await KeyVault.open(sealer, { nowMs: clock(), nMax: c.ENCLAVE_SEATS_MAX, logLine: (s) => console.log(s) });
  const log = new ReplayLog(sealer, c.ENCLAVE_DATA_DIR);
  const kill: KillSwitch = { global: false, masters: new Set() };
  if (await sealer.has("config/kill")) { const k = JSON.parse(fromUtf8(await sealer.unseal("config/kill"))); kill.global = !!k.global; kill.masters = new Set(k.masters); }
  const adapters: AdapterFactory = (masterId, venue, signer, rec) => {
    // each venue's dex is fixed by name (HL_VENUE_DEX); the config allow-list is checked again here
    if (venue in HL_VENUE_DEX && !c.ENCLAVE_HL_DEXES.includes(HL_VENUE_DEX[venue])) throw new Error(`dex for ${venue} not allowed`);
    if (venue in HL_VENUE_DEX) return new HyperliquidAdapter({ net, dex: HL_VENUE_DEX[venue], master: masterId as `0x${string}`, agent: signer as VenueSigner }, venue);
    throw new Error(`no adapter for ${venue}`);
  };
  const prices = enclaveFeeds(env, net, log, clock); // todo 19: the runner's only price input
  // row 66: the model path is on by default; its key stays in this container's env (proposer.ts reads it, nothing logs it)
  const proposer = proposerFromEnv(env) ?? undefined;
  const runner = await Runner.open({ vault, log, sealer, kill, config: engineConfig(), adapters, network: net, feeds: prices.feeds, proposer,
    logLine: (s) => console.log(s) });
  bindRunner(runner);
  bindReplay(log, runner.seedKeyForReplay);
  const dstack = c.ENCLAVE_SEALER === "dstack" ? new DstackClient() : null;
  const composeHash = async () => (dstack ? (await dstack.info()).composeHash : "dev-unmeasured");
  const app = buildApi({ corsOrigins: c.ENCLAVE_CORS_ORIGINS, vault, runner, sealer, network: net, version: c.ENCLAVE_VERSION, composeHash, confirm: httpConfirmer(net), allowedVenues: c.ENCLAVE_VENUES, now: clock,
    ...(claims && plans ? { plans, tags: claims.tags } : {}),
    sentence: sentenceParserFromEnv(env), // the plain-language mandate: same provider and key as the proposer
    region: { mode: c.REGION_MODE, trustedProxies: c.REGION_TRUSTED_PROXIES, header: c.REGION_COUNTRY_HEADER, edge: edgeCheck(c.ENCLAVE_EDGE_SECRET_SHA256),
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
  console.log(`enclave up net=${net} sealer=${sealer.kind} port=${server?.port ?? "-"} jobs=${c.ENCLAVE_JOBS.join(",")} plans=${plans ? "chain" : "off"}`);
  return { app, runner, server, stop: () => { if (timer) clearInterval(timer); clearInterval(upkeep); prices.stop(); server?.stop(true); } };
}

