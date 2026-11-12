// Shared fixtures for the enclave tests: mock venues, a wired runner, signed requests. Test key material lives only
// in memory or under ~/.subrosa/enclave-test/ (mode 700), never inside a repository.
import { mkdirSync, mkdtempSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { PlaceResult, VenueAdapter, VenueFill, VenueOrder, VenuePosition } from "../../src/venues/types";
import { buildApi, type VenuePoster } from "../../src/enclave/api";
import { sha256Hex } from "../../src/enclave/canon";
import { engineConfig } from "../../src/enclave/main";
import { ReplayLog } from "../../src/enclave/replay";
import { Runner, type Feeds, type FeedSnapshot, type KillSwitch } from "../../src/enclave/runner";
import { MemorySealer, type Sealer } from "../../src/enclave/sealer";
import { KeyVault, type AgentVenue } from "../../src/enclave/vault";
import { parseMandate, type TemplateId } from "../../src/mandate/parse";
import type { RegionConfig } from "../../src/region";

export const DAY = 86_400_000;
export const MIN = 60_000;

export function testDir(tag: string): string {
  const root = join(homedir(), ".subrosa", "enclave-test");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return mkdtempSync(join(root, `${tag}-`));
}

export type PlaceMode = "ok" | "reject" | "throw" | "hang" | "nofill" | "nomatch";

/** In-memory venue: fills every accepted order at once, tracks signed USD per market, clips reduce-only. */
export class MockVenue implements VenueAdapter {
  pos = new Map<string, number>();
  orders: VenueOrder[] = [];
  /** Every order that reached the venue (accepted or not), in order. */
  placed: VenueOrder[] = [];
  cancels: string[] = [];
  attempts = 0;
  /** Per-attempt behaviour queue; when empty, `mode` applies. */
  script: PlaceMode[] = [];
  mode: PlaceMode = "ok";
  readFails = false;
  /** Every fill, tagged with its order's clientId (what the venue's fills endpoint reports). */
  fillLog: VenueFill[] = [];
  constructor(public id: VenueAdapter["id"], public equity = 50_000) {}
  async place(o: VenueOrder): Promise<PlaceResult> {
    this.attempts++;
    const m = this.script.shift() ?? this.mode;
    this.placed.push({ ...o });
    if (m === "throw") throw new Error("venue 502");
    if (m === "hang") return new Promise(() => {});
    if (m === "reject") return { ok: false, code: "venue_error", raw: null };
    if (m === "nofill") return { ok: true, orderId: "unfilled" }; // an IOC acknowledged with no liquidity
    if (m === "nomatch") return { ok: false, code: "ioc_no_match", raw: null }; // Hyperliquid: could not immediately match
    const held = this.pos.get(o.market) ?? 0;
    let usd = o.usd;
    if (o.reduceOnly) {
      const reducing = (held > 0 && o.side === "sell") || (held < 0 && o.side === "buy");
      if (!reducing) return { ok: false, code: "reduce_only_rejected", raw: null };
      usd = Math.min(usd, Math.abs(held));
    }
    this.pos.set(o.market, Math.round((held + (o.side === "buy" ? usd : -usd)) * 100) / 100);
    this.orders.push({ ...o, usd });
    this.fillLog.push({ market: o.market, side: o.side, usd, px: 1, atMs: 0, fee: 0, clientId: o.clientId });
    return { ok: true, orderId: `o${this.orders.length}` };
  }
  async cancel(_m: string, clientId: string) { this.cancels.push(clientId); return { ok: true }; }
  async cancelAll() { return 0; }
  async positions(): Promise<VenuePosition[]> {
    if (this.readFails) throw new Error("read failed");
    return [...this.pos].filter(([, u]) => u !== 0).map(([market, sizeUsd]) => ({ market, sizeUsd, entryPx: 1, liqPx: null, marginUsd: Math.abs(sizeUsd) }));
  }
  async fills(_s: number): Promise<VenueFill[]> { if (this.readFails) throw new Error("read failed"); return this.fillLog.map((f) => ({ ...f })); }
  async equityUsd(): Promise<number> { if (this.readFails) throw new Error("read failed"); return this.equity; }
  gross(): number { return [...this.pos.values()].reduce((a, b) => a + Math.abs(b), 0); }
}

export class StaticFeeds implements Feeds {
  snap: FeedSnapshot = { prices: {}, highs20d: {}, stockExposureUsd: {} };
  per = new Map<string, FeedSnapshot>();
  async snapshot(masterId: string): Promise<FeedSnapshot> { return this.per.get(masterId) ?? this.snap; }
}

export interface Env {
  sealer: Sealer; vault: KeyVault; log: ReplayLog; runner: Runner; kill: KillSwitch; feeds: StaticFeeds;
  venues: Map<string, MockVenue>; logLines: string[]; poster: VenuePoster & { calls: number };
}

export async function makeEnv(o: { sealer?: Sealer; dir?: string | null; persist?: boolean; childTif?: VenueOrder["tif"]; ioTimeoutMs?: number; equity?: number; placeMode?: PlaceMode } = {}): Promise<Env> {
  const sealer = o.sealer ?? new MemorySealer();
  const vault = await KeyVault.open(sealer);
  const log = new ReplayLog(sealer, o.dir ?? null);
  const kill: KillSwitch = { global: false, masters: new Set() };
  const feeds = new StaticFeeds();
  const venues = new Map<string, MockVenue>();
  const logLines: string[] = [];
  const runner = await Runner.open({
    vault, log, sealer, kill, config: engineConfig(), feeds, network: "testnet", persist: o.persist ?? false,
    childTif: o.childTif, ioTimeoutMs: o.ioTimeoutMs ?? 200, logLine: (s) => logLines.push(s),
    adapters: (masterId, venue) => {
      const k = `${masterId}|${venue}`;
      let v = venues.get(k);
      if (!v) { v = new MockVenue(venue as VenueAdapter["id"], o.equity ?? 50_000); if (o.placeMode) v.mode = o.placeMode; venues.set(k, v); }
      return v;
    },
  });
  const poster = { calls: 0, async post() { poster.calls++; return { ok: true }; } };
  return { sealer, vault, log, runner, kill, feeds, venues, logLines, poster };
}

/** A master with an active agent on `venue` (approval treated as posted) and a parsed mandate. */
export async function addMaster(env: Env, nowMs: number, template: TemplateId, params: unknown, venue: AgentVenue = "hl-tradexyz", master?: `0x${string}`): Promise<`0x${string}`> {
  const id = (master ?? privateKeyToAccount(generatePrivateKey()).address).toLowerCase() as `0x${string}`;
  if (venue === "arcus") await env.vault.newEd25519Agent(id, "arcus", nowMs);
  else await env.vault.newEvmAgent(id, venue, nowMs);
  await env.vault.activate(id, venue, nowMs + 30 * DAY);
  await env.runner.setMandate(id, parseMandate(template, params, nowMs, "testnet"));
  return id;
}

/** Todo 30: the venue accepted the approval for the agent this master asked for at /agents (it is live from now). */
export async function approve(env: Env, master: string, nowMs: number, venue: AgentVenue = "hl-tradexyz"): Promise<void> {
  await env.vault.activate(master.toLowerCase(), venue, nowMs + 30 * DAY);
}

export function venueOf(env: Env, master: string, venue: AgentVenue = "hl-tradexyz"): MockVenue {
  const v = env.venues.get(`${master.toLowerCase()}|${venue}`);
  if (!v) throw new Error("venue not created yet (run a tick first)");
  return v;
}

/** Test clock: never the wall clock, so a test gives the same answer whatever day it runs. `signed` without a ts
 *  advances it by 1 ms (each default request gets a fresh timestamp); `api` without a clock reads it. */
export const TEST_T0 = Date.UTC(2026, 10, 16, 15, 0);
let testNow = TEST_T0;
export const testClock = (): number => testNow;

/** Region config for tests: the DB lookup names every peer as an allowed country (DE). */
export const TEST_REGION: RegionConfig = { mode: "db", trustedProxies: [], lookup: () => "DE" };
/** Bun hands the server to fetch as env (requestIP); tests give each request a fixed peer address the same way. */
export const withPeer = <A extends { fetch: (r: Request, env?: unknown) => Response | Promise<Response> }>(app: A, ip: string | (() => string) = "192.0.2.1") =>
  ({ fetch: (r: Request) => app.fetch(r, { requestIP: () => ({ address: typeof ip === "string" ? ip : ip() }) }) });

export function api(env: Env, now: () => number = testClock, region: RegionConfig = TEST_REGION) {
  return withPeer(buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "test", composeHash: async () => "dev-unmeasured", poster: env.poster, now, region }));
}

export const newUser = (): PrivateKeyAccount => privateKeyToAccount(generatePrivateKey());

export async function signed(app: { fetch: (r: Request) => Response | Promise<Response> }, user: PrivateKeyAccount, method: string, path: string,
  body: unknown = undefined, o: { ts?: number; sig?: string; as?: string } = {}): Promise<Response> {
  const raw = method === "GET" ? "" : JSON.stringify(body ?? {});
  const ts = o.ts ?? ++testNow;
  const sig = o.sig ?? (await user.signMessage({ message: `${method}\n${path}\n${sha256Hex(raw)}\n${ts}` }));
  return app.fetch(new Request(`http://enclave${path}`, { method, body: method === "GET" ? undefined : raw,
    headers: { "content-type": "application/json", "x-subrosa-ts": String(ts), "x-subrosa-sig": sig } }));
}

/** Monday 2026-11-16 15:00 UTC = 10:00 ET (regular hours). */
export const MON_RTH = Date.UTC(2026, 10, 16, 15, 0);
