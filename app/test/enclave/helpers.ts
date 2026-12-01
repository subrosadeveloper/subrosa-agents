// Shared fixtures for the enclave tests: mock venues, a wired runner, signed requests. Test key material lives only
// in memory or under ~/.subrosa/enclave-test/ (mode 700), never inside a repository.
import type { KeeperBackend } from "../../src/venues/keeper";
import type { Proposer } from "../../src/mandate/proposer";
import { mkdirSync, mkdtempSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { PlaceResult, VenueAdapter, VenueFill, VenueOrder, VenuePosition } from "../../src/venues/types";
import { createHmac } from "node:crypto";
import { buildApi, type ApiDeps, type VenueConfirmer } from "../../src/enclave/api";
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
  venues: Map<string, MockVenue>; logLines: string[]; poster: VenueConfirmer & { calls: number; refuse?: string };
}

export async function makeEnv(o: { nMax?: number; nowMs?: number; sealer?: Sealer; dir?: string | null; persist?: boolean; childTif?: VenueOrder["tif"]; ioTimeoutMs?: number; equity?: number; placeMode?: PlaceMode; keeper?: KeeperBackend; proposer?: Proposer } = {}): Promise<Env> {
  const sealer = o.sealer ?? new MemorySealer();
  const logLines: string[] = [];
  const vault = await KeyVault.open(sealer, { nMax: o.nMax, nowMs: o.nowMs ?? TEST_T0, logLine: (s) => logLines.push(s) });
  const log = new ReplayLog(sealer, o.dir ?? null);
  const kill: KillSwitch = { global: false, masters: new Set() };
  const feeds = new StaticFeeds();
  const venues = new Map<string, MockVenue>();
  const runner = await Runner.open({
    vault, log, sealer, kill, config: engineConfig(), feeds, network: "testnet", persist: o.persist ?? false,
    keeper: o.keeper, proposer: o.proposer, childTif: o.childTif, ioTimeoutMs: o.ioTimeoutMs ?? 200, logLine: (s) => logLines.push(s),
    adapters: (masterId, venue) => {
      const k = `${masterId}|${venue}`;
      let v = venues.get(k);
      if (!v) { v = new MockVenue(venue as VenueAdapter["id"], o.equity ?? 50_000); if (o.placeMode) v.mode = o.placeMode; venues.set(k, v); }
      return v;
    },
  });
  const poster: Env["poster"] = { calls: 0, async confirm() { poster.calls++; return poster.refuse ? { ok: false, code: poster.refuse } : { ok: true }; } };
  return useEnv({ sealer, vault, log, runner, kill, feeds, venues, logLines, poster });
}

/** The request keys the tests' owners hold, by master (what a browser derives next to the master key). */
const reqKeys = new Map<string, Buffer>();
export const holdKey = (master: string, key: Buffer): void => void reqKeys.set(master.toLowerCase(), key);
export const reqKeyOf = (master: string): Buffer | undefined => reqKeys.get(master.toLowerCase());
let seatSeq = 0;

/** Gives `master` a seat with an agent on `venue`, as the activation does once the venue confirmed the approval
 *  (SeatStore.admit is that one place). Returns the request key the owner now holds. */
export async function seat(env: Env, master: string, nowMs: number, venue: AgentVenue = "hl-tradexyz", o: { validUntilMs?: number; accountIndex?: number } = {}): Promise<Buffer> {
  const m = master.toLowerCase(), st = env.vault.seats;
  const key = reqKeys.get(m) ?? createHmac("sha256", "test-request-key").update(`${m}|${++seatSeq}`).digest();
  const t = Math.max(nowMs, (st.get(m)?.venues[venue]?.t ?? 0) + 1);
  st.admit(m, venue, { t, id: st.agentId(m, venue, t), validUntilMs: o.validUntilMs ?? nowMs + 30 * DAY }, key, nowMs);
  reqKeys.set(m, key);
  env.runner.ensureMaster(m);
  await st.save(m);
  return key;
}

/** A master with a seat on `venue` and a parsed mandate. */
export async function addMaster(env: Env, nowMs: number, template: TemplateId, params: unknown, venue: AgentVenue = "hl-tradexyz", master?: `0x${string}`): Promise<`0x${string}`> {
  const id = (master ?? privateKeyToAccount(generatePrivateKey()).address).toLowerCase() as `0x${string}`;
  await seat(env, id, nowMs, venue);
  await env.runner.setMandate(id, parseMandate(template, params, nowMs, "testnet"));
  return id;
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

export const TEST_BOOT = "00000000000000aa";
export function api(env: Env, now: () => number = testClock, region: RegionConfig = TEST_REGION, extra: Partial<ApiDeps> = {}) {
  return withPeer(buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "test", composeHash: async () => "dev-unmeasured", confirm: env.poster, now, region,
    bootId: TEST_BOOT, logLine: (s) => env.logLines.push(s), ...extra }));
}

export const newUser = (): PrivateKeyAccount => privateKeyToAccount(generatePrivateKey());
type App = { fetch: (r: Request) => Response | Promise<Response> };
let lastEnv: Env | null = null;
export const useEnv = (env: Env): Env => (lastEnv = env);

/** An owner's request: the MAC under its request key, no signature. `key`, `epoch` and `mac` override what the helper
 *  knows. Like a real client it reads a 401 stale_ts (the enclave's epoch and floor) and tries once more, unless the
 *  test fixed the epoch or the MAC itself. */
export async function owned(app: App, master: string, method: string, path: string, body: unknown = undefined,
  o: { ts?: number; key?: Buffer; epoch?: string; mac?: string; raw?: string; noRetry?: boolean } = {}): Promise<Response> {
  const m = master.toLowerCase(), raw = o.raw ?? (method === "GET" ? "" : JSON.stringify(body ?? {}));
  const key = o.key ?? reqKeys.get(m) ?? Buffer.alloc(32, 1);
  const st = lastEnv?.vault.seats.get(m);
  const send = (ts: number, epoch: string): Response | Promise<Response> => {
    const mac = o.mac ?? createHmac("sha256", key).update(`subrosa-req-v2\n${method}\n${path}\n${sha256Hex(raw)}\n${ts}\n${epoch}`).digest("hex");
    return app.fetch(new Request(`http://enclave${path}`, { method, body: method === "GET" ? undefined : raw,
      headers: { "content-type": "application/json", "x-subrosa-ts": String(ts), "x-subrosa-mac": mac, "x-subrosa-epoch": epoch } }));
  };
  const ts = o.ts ?? ++testNow;
  const r = await send(ts, o.epoch ?? `${TEST_BOOT}.${st?.nonce ?? "00000000"}.${(st?.gen ?? 0).toString(16)}`);
  if (r.status !== 401 || o.epoch !== undefined || o.mac !== undefined || o.noRetry) return r;
  const j = (await r.clone().json().catch(() => ({}))) as { error?: string; epoch?: string; after?: number };
  if (j.error !== "stale_ts" || typeof j.epoch !== "string") return r;
  return send(Math.max(ts, (j.after ?? 0) + 1), j.epoch);
}

/** Old two-step fixture, kept for the runner tests: note when an agent was asked for, then seat it with that expiry. */
const askedAt = new Map<string, number>();
export async function pendingAgent(_env: Env, master: string, venue: AgentVenue, nowMs: number): Promise<void> { askedAt.set(`${master.toLowerCase()}|${venue}`, nowMs); }
export async function activateAgent(env: Env, master: string, venue: AgentVenue, validUntilMs: number): Promise<void> {
  const k = `${master.toLowerCase()}|${venue}`;
  await seat(env, master, askedAt.get(k) ?? TEST_T0, venue, { validUntilMs });
  askedAt.delete(k);
}

/** A request from `user`: the owner's MAC when the tests seated it (helpers.seat, onboard), else the master's
 *  signature, which is what a newcomer's two agents calls are judged by. */
export async function signed(app: App, user: PrivateKeyAccount, method: string, path: string,
  body: unknown = undefined, o: { ts?: number; sig?: string; as?: string } = {}): Promise<Response> {
  const m = user.address.toLowerCase();
  if (!o.sig && reqKeys.has(m) && path.toLowerCase().includes(m)) return owned(app, m, method, path, body, { ts: o.ts });
  const raw = method === "GET" ? "" : JSON.stringify(body ?? {});
  const ts = o.ts ?? ++testNow;
  const sig = o.sig ?? (await user.signMessage({ message: `${method}\n${path}\n${sha256Hex(raw)}\n${ts}` }));
  return app.fetch(new Request(`http://enclave${path}`, { method, body: method === "GET" ? undefined : raw,
    headers: { "content-type": "application/json", "x-subrosa-ts": String(ts), "x-subrosa-sig": sig } }));
}

/** The whole newcomer path over the API: ask for an agent, sign the approval, activate. The user is an owner after. */
export async function onboard(app: App, env: Env, user: PrivateKeyAccount, venue: AgentVenue = "hl-tradexyz", ts?: () => number, askExtra: Record<string, unknown> = {}): Promise<{ ask: Response; active: Response; reply: Record<string, any> }> {
  useEnv(env);
  const base = `/v1/masters/${user.address}`;
  const ask = await signed(app, user, "POST", `${base}/agents`, { venue, ...askExtra }, { ts: ts?.() });
  const reply = (await ask.clone().json()) as Record<string, any>;
  if (!ask.ok) return { ask, active: ask, reply };
  const key = createHmac("sha256", "test-request-key").update(`${user.address.toLowerCase()}|onboard|${++seatSeq}`).digest();
  const signature = reply.typedData ? await user.signTypedData(reply.typedData) : `0x${"11".repeat(65)}`;
  const active = await signed(app, user, "POST", `${base}/agents/active`, { ticket: reply.ticket, signature, reqKey: `0x${key.toString("hex")}` }, { ts: ts?.() });
  if (active.ok) reqKeys.set(user.address.toLowerCase(), key);
  return { ask, active, reply };
}

/** Monday 2026-11-16 15:00 UTC = 10:00 ET (regular hours). */
export const MON_RTH = Date.UTC(2026, 10, 16, 15, 0);
