// Model-based property harness for the enclave's admission, key and vault-state area.
// A seeded list of steps (owners, strangers, funded strangers, the operator, the clock) runs against the real Hono
// app from buildApi with a fake clock, a counting sealer, a counting recover, a mock venue and a manual timer queue.
// A small model (seats, brakes, bucket levels) says what class of answer each request must get, and the six
// properties P1 to P6 are checked after every step. Everything is a pure function of the seed: no wall clock, no
// random source but the seeded one (agent keys the enclave draws never reach a check).
//
// Actors speak through a Driver: everything on the wire is built there. The driver here speaks the seat contract
// (owners send the request MAC alone; newcomers sign the two agents calls; tickets). The driver for the contract
// before it, and the failures these same properties found on it, are in git at 69e66f4 (admission-model.baseline.md).
import { createHmac } from "node:crypto";
import { keccak256, recoverMessageAddress, toHex, verifyTypedData } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { requestKey } from "../../../sdk/src/derive";
import { buildApi, type AdmissionStats, type VenueConfirmer } from "../../src/enclave/api";
import { sha256Hex } from "../../src/enclave/canon";
import { AUTH_WINDOW_MS, NEWCOMER_UNITS, type ApiLimits } from "../../src/enclave/limits";
import { SEAT_REAP_GRACE_MS, TICKET_TTL_MS } from "../../src/enclave/seats";
import { engineConfig } from "../../src/enclave/main";
import { ReplayLog } from "../../src/enclave/replay";
import { Runner, type KillSwitch } from "../../src/enclave/runner";
import { MemorySealer, type Sealer } from "../../src/enclave/sealer";
import { KeyVault, type AgentVenue } from "../../src/enclave/vault";
import type { VenueAdapter } from "../../src/venues/types";
import { MockVenue, StaticFeeds, TEST_REGION, TEST_T0 } from "./helpers";

// ---------------------------------------------------------------- constants of the properties (the design's numbers)
export const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
export const BOUNDS = {
  ownerPerMin: 20, ownerWritesPerMin: 6, renewalsPerDay: 4,
  recoveriesPerMin: 6_084,
  seatRecordBytes: 1_024, runnerRecordBytes: 4_096,
  ringSize: 64,
  blobsPerSeat: 2, blobConstants: 16, heapItemsPerSeat: 4,
  agentDays: 30,
} as const;
export const PROPERTIES = ["P1", "P2", "P3", "P4", "P5", "P6"] as const;
export type Prop = (typeof PROPERTIES)[number] | "M"; // M: the answer's class is not the one the model predicted

// ---------------------------------------------------------------- seeded randomness
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- the counting sealer
const SEAL_OVERHEAD = 28;
export class CountingSealer implements Sealer {
  readonly kind = "memory" as const;
  private inner: MemorySealer;
  private sizes = new Map<string, number>();
  totalBytes = 0; writes = 0; bytesWritten = 0; largestWrite = 0; largestEver = 0; largestName = "";
  /** The next seal throws once (a seal that fails, or a restart in the middle of one). */
  failNext = false;
  constructor(root: Uint8Array) { this.inner = new MemorySealer(root); }
  get blobCount(): number { return this.sizes.size; }
  deriveKey(path: string) { return this.inner.deriveKey(path); }
  async seal(name: string, bytes: Uint8Array): Promise<void> {
    if (this.failNext) { this.failNext = false; throw new Error("seal failed (injected)"); }
    await this.inner.seal(name, bytes);
    const n = bytes.byteLength + SEAL_OVERHEAD;
    this.totalBytes += n - (this.sizes.get(name) ?? 0);
    this.sizes.set(name, n);
    this.writes++; this.bytesWritten += n;
    if (n > this.largestWrite) this.largestWrite = n;
    if (n > this.largestEver) { this.largestEver = n; this.largestName = name.split("/")[0]!; }
  }
  unseal(name: string) { return this.inner.unseal(name); }
  has(name: string) { return this.inner.has(name); }
  list(prefix: string) { return this.inner.list(prefix); }
  async remove(name: string): Promise<void> {
    await this.inner.remove(name);
    this.totalBytes -= this.sizes.get(name) ?? 0;
    this.sizes.delete(name);
  }
}

// ---------------------------------------------------------------- the mock venue (what the enclave posts approvals to)
export class ModelVenue implements VenueConfirmer {
  calls = 0;
  /** Masters the venue accepts an approval from (they deposited). */
  funded = new Set<string>();
  approved = new Set<string>();
  balanceUsd = new Map<string, number>();
  async confirm(venue: AgentVenue, master: `0x${string}`): Promise<{ ok: boolean; code?: string }> {
    this.calls++;
    // every W1 venue is a Hyperliquid dex: the venue accepts an approval only from a master that deposited
    void venue;
    const m = master.toLowerCase();
    if (!this.funded.has(m)) return { ok: false, code: "must_deposit" };
    this.approved.add(m);
    return { ok: true };
  }
}

// ---------------------------------------------------------------- the system under test
export interface Wire { method: "GET" | "POST"; path: string; headers: Record<string, string>; body: string; ip: string }
/** rec: signature recoveries and typed-data verifications; drv: key derivations; loops: iterations the API reported. */
export interface Meter { rec: number; drv: number; loops: number; writes: number; bytes: number; largest: number; venue: number; timers: number; dBlobs: number; dBytes: number }
export interface Answer { status: number; ok: boolean; json: Record<string, unknown>; m: Meter }

const turn = (): Promise<void> => new Promise((r) => setImmediate(r));

export class World {
  t = TEST_T0;
  maxT = TEST_T0;
  readonly sealer: CountingSealer;
  readonly venue = new ModelVenue();
  recoveries = 0; derivations = 0; loops = 0;
  restarts = 0;
  private timers: (() => void)[] = [];
  /** The API's global counters (the newcomer and relay buckets), read only to check a refusal was a permitted one. */
  stats: () => AdmissionStats = () => ({ newcomerUnits: 0, relayTokens: 0, epochBoot: "" });
  private app!: { fetch: (r: Request, env?: unknown) => Response | Promise<Response> };
  private vault!: KeyVault;
  private runner!: Runner;
  private constructor(private seed: number, private limits: Partial<ApiLimits>) {
    this.sealer = new CountingSealer(Buffer.from(keccak256(toHex(`admission-model/sealer/${seed}`)).slice(2), "hex"));
  }
  static async open(seed: number, limits: Partial<ApiLimits> = {}): Promise<World> { const w = new World(seed, limits); await w.boot(); return w; }

  /** What main.ts does at start, against the same sealed files. */
  private async boot(): Promise<void> {
    this.timers = [];
    this.vault = await KeyVault.open(this.sealer, { nowMs: this.t, logLine: () => {} });
    const kill: KillSwitch = { global: false, masters: new Set() };
    const venues = new Map<string, MockVenue>();
    this.runner = await Runner.open({
      vault: this.vault, log: new ReplayLog(this.sealer, null), sealer: this.sealer, kill, config: engineConfig(), feeds: new StaticFeeds(),
      network: "testnet", persist: true, ioTimeoutMs: 200, logLine: () => {},
      adapters: (masterId, venue) => {
        const k = `${masterId}|${venue}`;
        let v = venues.get(k);
        if (!v) { v = new MockVenue(venue as VenueAdapter["id"]); venues.set(k, v); }
        return v;
      },
    });
    this.app = buildApi({
      vault: this.vault, runner: this.runner, sealer: this.sealer, network: "testnet", version: "model", composeHash: async () => "dev-unmeasured",
      confirm: this.venue, now: () => this.t, region: TEST_REGION, limits: this.limits, logLine: () => {},
      bootId: keccak256(toHex(`admission-model/boot/${this.seed}/${this.restarts}`)).slice(2, 18),
      recover: (a) => { this.recoveries++; return recoverMessageAddress(a); },
      verifyTyped: (a) => { this.recoveries++; return verifyTypedData(a); },
      work: (kind, n) => { if (kind === "derive") this.derivations += n; else this.loops += n; },
      onStats: (read) => { this.stats = read; },
    });
  }
  /** A restart is never instantaneous: the clock is at least 1 ms further on when the enclave is back. */
  async restart(): Promise<void> { this.restarts++; this.t += 1; if (this.t > this.maxT) this.maxT = this.t; await this.boot(); }

  /** Moves the clock and runs what main.ts runs on its timer: the reaper, here to the end of a full pass (never
   *  inside a request). */
  async clock(deltaMs: number): Promise<void> {
    this.t += deltaMs;
    if (this.t > this.maxT) this.maxT = this.t;
    for (;;) {
      const r = await this.vault.seats.reap(() => this.t, { dead: (m) => this.runner.venueDead(m, this.t), onRemoved: (m) => this.runner.drop(m), pause: async () => {} });
      if (r.wrapped) break;
    }
    await turn(); // the removed records leave the sealer
  }

  /** Heap proxy: `seats.size`, the one size the area exports. */
  heapItems(): number { return this.vault.stats().seats; }
  /** True when the enclave holds a seat for this master. */
  isLive(master: string): boolean { return this.vault.hasActive(master.toLowerCase()); }

  private snap() { return { rec: this.recoveries, drv: this.derivations, loops: this.loops, writes: this.sealer.writes, bytes: this.sealer.bytesWritten, venue: this.venue.calls, blobs: this.sealer.blobCount, total: this.sealer.totalBytes }; }

  /** One request, run to its answer. A request that waits on a timer gets the timer fired (and counted). */
  async send(w: Wire): Promise<Answer> { return (await this.sendAll([w]))[0]!; }

  /** Several requests started in the same turn (none awaited before the next starts). The meter is shared. */
  async sendAll(ws: Wire[]): Promise<Answer[]> {
    const b = this.snap();
    this.sealer.largestWrite = 0;
    const out: (Response | null)[] = ws.map(() => null);
    let left = ws.length;
    ws.forEach((w, i) => {
      const req = new Request(`http://enclave${w.path}`, { method: w.method, headers: w.headers, body: w.method === "GET" ? undefined : w.body });
      Promise.resolve().then(() => this.app.fetch(req, { requestIP: () => ({ address: w.ip }) }))
        .then((r) => { out[i] = r; left--; }, () => { out[i] = new Response("{}", { status: 599 }); left--; });
    });
    let timers = 0, idle = 0;
    while (left > 0) {
      await turn();
      if (left === 0) break;
      if (++idle < 3) continue;
      const f = this.timers.shift();
      if (f) { timers++; f(); idle = 0; } else if (idle > 200) throw new Error("a request never answered and no timer is waiting");
    }
    const a = this.snap();
    const m: Meter = { rec: a.rec - b.rec, drv: a.drv - b.drv, loops: a.loops - b.loops, writes: a.writes - b.writes, bytes: a.bytes - b.bytes, largest: this.sealer.largestWrite, venue: a.venue - b.venue, timers, dBlobs: a.blobs - b.blobs, dBytes: a.total - b.total };
    const answers: Answer[] = [];
    for (const r of out) {
      let json: Record<string, unknown> = {};
      try { const v = JSON.parse(await r!.text()); if (v && typeof v === "object") json = v as Record<string, unknown>; } catch { /* not JSON */ }
      answers.push({ status: r!.status, ok: r!.status >= 200 && r!.status < 300, json, m });
    }
    return answers;
  }
}

// ---------------------------------------------------------------- actors and drivers
export type ActorKind = "owner" | "stranger" | "funded";
export interface Actor {
  name: string; kind: ActorKind; acct: PrivateKeyAccount; master: string; ip: string;
  root: `0x${string}`; keyIndex: number;
  /** The request key in force, as far as this client knows. */
  key?: `0x${string}`; staged?: `0x${string}`;
  lastTs: number; junk: number;
  /** What the enclave last told this client: the epoch its requests must name, and the floor its ts must pass. */
  epoch?: string; minTs?: number;
  /** The restart count at this client's last accepted owner request (one stale_ts retry is allowed after a restart). */
  boot?: number;
  /** The same for clock steps back: how many the model had seen at this client's last accepted owner request. */
  back?: number;
  /** What /agents answered, per venue, until it is activated. */
  handles: Map<AgentVenue, { id: number; reply: Record<string, unknown>; atMs: number }>;
}
export type Auth = "ok" | "junk-sig" | "bad-mac" | "no-mac";

/** One wire contract. Everything an actor sends is built here; the harness never formats a header itself. */
export interface Driver {
  readonly name: string;
  /** A request for `master`'s route, authenticated (or not, per `auth`) by `signer` at client time `ts`. */
  wire(signer: Actor, master: string, method: "GET" | "POST", route: string, body: string, ts: number, auth: Auth): Promise<Wire>;
  /** Body that asks for an agent key on `venue`; `rotate` also asks for a new request key. */
  agentsBody(a: Actor, venue: AgentVenue, rotate: boolean): Record<string, unknown>;
  /** Reads the answer of the agents call (the request key may come into force here). */
  afterAgents(a: Actor, reply: Record<string, unknown>): void;
  /** Body that activates what the agents call answered: the master's approval signature and whatever else the contract wants. */
  activateBody(a: Actor, venue: AgentVenue, reply: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** Reads the activation's answer. True when the master now has its request key in force (a seat with a key). */
  afterActive(a: Actor, reply: Record<string, unknown>): boolean;
  /** Reads a 401 stale_ts answer (the enclave's epoch and floor), so the next try can pass. */
  onStale(a: Actor, reply: Record<string, unknown>): void;
  /** A body for the activation route that carries a forged proof (a ticket the enclave never issued, or a bad approval). */
  forgedActivateBody(a: Actor, venue: AgentVenue): Record<string, unknown>;
}

const mac = (key: string, msg: string): string => createHmac("sha256", Buffer.from(key.slice(2), "hex")).update(msg).digest("hex");
const junkSig = (k: number): string => `0x${"1".padStart(64, "0")}${(k + 1).toString(16).padStart(64, "0")}1b`;
const pathOf = (master: string, route: string): string => `/v1/masters/${master}/${route}`;

/** The seat contract. An owner (a client that holds a request key) sends the MAC alone: HMAC over "subrosa-req-v2",
 *  method, path, body hash, ts and the epoch. On the two agents routes every client also signs (EIP-191 by the
 *  master): that is what a master with no seat is judged by, and a client cannot know its seat was reaped. The agents
 *  call answers a ticket; the activation carries {ticket, signature, reqKey}. */
export class NextContractDriver implements Driver {
  readonly name = "seats (MAC + tickets)";
  async wire(signer: Actor, master: string, method: "GET" | "POST", route: string, body: string, ts: number, auth: Auth): Promise<Wire> {
    const path = pathOf(master, route), raw = method === "GET" ? "" : body;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (auth === "no-mac") return { method, path, headers, body: raw, ip: signer.ip };
    headers["x-subrosa-ts"] = String(ts);
    const agents = route === "agents" || route === "agents/active";
    if (auth === "junk-sig") { headers["x-subrosa-sig"] = junkSig(signer.junk++); return { method, path, headers, body: raw, ip: signer.ip }; }
    if (agents || !signer.key) headers["x-subrosa-sig"] = (await signer.acct.signMessage({ message: `${method}\n${path}\n${sha256Hex(raw)}\n${ts}` })).toLowerCase();
    const epoch = signer.epoch ?? "00.00000000.0";
    const msg = `subrosa-req-v2\n${method}\n${path}\n${sha256Hex(raw)}\n${ts}\n${epoch}`;
    if (auth === "bad-mac") { headers["x-subrosa-mac"] = mac(keccak256(toHex(`wrong/${signer.junk++}`)), msg); headers["x-subrosa-epoch"] = epoch; }
    else if (signer.key) { headers["x-subrosa-mac"] = mac(signer.key, msg); headers["x-subrosa-epoch"] = epoch; }
    return { method, path, headers, body: raw, ip: signer.ip };
  }
  agentsBody(a: Actor, venue: AgentVenue, rotate: boolean): Record<string, unknown> {
    if (rotate || !a.key) a.staged ??= requestKey(a.root, ++a.keyIndex); // sent with the activation
    return { venue };
  }
  afterAgents(): void { /* nothing comes into force at the agents call */ }
  async activateBody(a: Actor, _venue: AgentVenue, reply: Record<string, unknown>): Promise<Record<string, unknown>> {
    const td = reply.typedData as Parameters<PrivateKeyAccount["signTypedData"]>[0] | null | undefined;
    if (!a.key) a.staged ??= requestKey(a.root, ++a.keyIndex);
    return { ticket: reply.ticket, signature: td ? await a.acct.signTypedData(td) : `0x${"11".repeat(65)}`, reqKey: a.staged ?? a.key };
  }
  afterActive(a: Actor, reply: Record<string, unknown>): boolean {
    if (a.staged) { a.key = a.staged; a.staged = undefined; }
    if (typeof reply.epoch === "string") a.epoch = reply.epoch;
    return !!a.key;
  }
  onStale(a: Actor, reply: Record<string, unknown>): void {
    // a new epoch: no earlier request can collide with a later one (the MAC binds the epoch), so the client may take
    // its time from the enclave again, even when that is behind what it stamped before
    if (typeof reply.epoch === "string") { if (reply.epoch !== a.epoch) a.lastTs = 0; a.epoch = reply.epoch; }
    if (typeof reply.after === "number") a.minTs = Math.max(a.minTs ?? 0, reply.after);
  }
  forgedActivateBody(a: Actor): Record<string, unknown> {
    const b64 = (x: string) => Buffer.from(x).toString("base64url");
    return { ticket: `${b64(JSON.stringify([1, a.master, "hl-tradexyz", 1_700_000_000_000 + a.junk]))}.${b64(keccak256(toHex(`forged/${a.junk++}`)).slice(2, 34))}`.slice(0, 500),
      signature: junkSig(a.junk++), reqKey: keccak256(toHex(`forged-key/${a.junk}`)) };
  }
}

// ---------------------------------------------------------------- steps
export type Who = "alice" | "olive" | "nora" | "stranger" | "funded" | "operator" | "clock";
export interface Step { who: Who; op: string; r: number; n?: number; ms?: number }
/** The step grammar: every op an actor can be given, with its weight in the random part of a run (0: prefixes only). */
export const GRAMMAR: readonly { who: Who; op: string; w: number }[] = [
  { who: "alice", op: "status", w: 8 }, { who: "alice", op: "poll", w: 7 }, { who: "alice", op: "brakeOn", w: 4 }, { who: "alice", op: "brakeOff", w: 4 },
  { who: "alice", op: "mandate", w: 3 }, { who: "alice", op: "renew", w: 2 }, { who: "alice", op: "rotateKey", w: 2 },
  { who: "olive", op: "renew", w: 1 },
  { who: "stranger", op: "junk", w: 8 }, { who: "stranger", op: "validOwn", w: 8 }, { who: "stranger", op: "malformed", w: 10 }, { who: "stranger", op: "replay", w: 8 },
  { who: "stranger", op: "ticketForged", w: 2 }, { who: "stranger", op: "ticketExpired", w: 2 }, { who: "stranger", op: "ticketOther", w: 2 },
  { who: "funded", op: "activate", w: 4 }, { who: "funded", op: "spend", w: 4 }, { who: "funded", op: "renew", w: 2 }, { who: "funded", op: "empty", w: 2 },
  { who: "operator", op: "restart", w: 1.5 }, { who: "operator", op: "restartDuringSeal", w: 0.5 }, { who: "operator", op: "clockForward", w: 0.5 }, { who: "operator", op: "clockBack", w: 1.5 },
  { who: "clock", op: "tick", w: 14 },
  // scripted (the PoC-shaped prefixes)
  { who: "alice", op: "join", w: 0 }, { who: "olive", op: "join", w: 0 }, { who: "nora", op: "join", w: 0 },
  { who: "stranger", op: "floodSources", w: 0 }, { who: "funded", op: "keyedJunk", w: 0 }, { who: "stranger", op: "fillHold", w: 0 },
  { who: "stranger", op: "askTwice", w: 0 }, { who: "stranger", op: "hugeField", w: 0 }, { who: "stranger", op: "unfundedSelfActivate", w: 0 },
  { who: "stranger", op: "liveNoSlotSpend", w: 0 }, { who: "funded", op: "doubleActivate", w: 0 }, { who: "operator", op: "sealFailsOnce", w: 0 },
];
export const PREFIXES = ["none", "many-sources", "keyed-junk", "fill-and-hold", "approved-fill", "ask-twice", "huge-field", "unfunded-self-activate", "double-activate", "seal-fails-once"] as const;
export type Prefix = (typeof PREFIXES)[number];
export const prefixOf = (seed: number): Prefix => PREFIXES[seed % PREFIXES.length]!;

/** How large the PoC prefixes are. "ci" keeps a seed to seconds; "full" uses the audit's own counts. */
export type Scale = "ci" | "full";
/** The key-slot cap of the contract before seats (EV-1u filled it); kept as the size of the approved-fill prefix. */
const OLD_SLOT_CAP = 1_536;
/** Joins a funded stranger makes at one instant: 5 units each, inside the newcomer burst of 100. */
const JOIN_BATCH = 20;
const SIZES = {
  ci: { sources: 2_001, keyed: 40, perKeyed: 2, fill: 64, approved: OLD_SLOT_CAP, askers: 300, spend: 200 },
  full: { sources: 200_001, keyed: 500, perKeyed: 60, fill: OLD_SLOT_CAP, approved: OLD_SLOT_CAP, askers: 12_000, spend: 6_100 },
} as const;

const S = (who: Who, op: string, o: Partial<Step> = {}): Step => ({ who, op, r: 0, ...o });
function prefixSteps(p: Prefix, scale: Scale): Step[] {
  const z = SIZES[scale];
  switch (p) {
    case "none": return [];
    case "many-sources": return [S("stranger", "floodSources", { n: z.sources })];
    case "keyed-junk": {
      const out: Step[] = [];
      for (let left = z.keyed; left > 0; left -= JOIN_BATCH) out.push(S("funded", "activate", { n: Math.min(JOIN_BATCH, left) }), S("clock", "tick", { ms: 4 * MIN }));
      for (let i = 0; i < z.perKeyed; i++) out.push(S("funded", "keyedJunk", { n: z.keyed }), S("clock", "tick", { ms: 1_000 }));
      return out;
    }
    case "fill-and-hold": return [S("stranger", "fillHold", { n: z.fill }), S("clock", "tick", { ms: 5 * MIN }), S("stranger", "fillHold", { n: z.fill }), S("clock", "tick", { ms: 2_000 }), S("nora", "join")];
    case "approved-fill": {
      const out: Step[] = [];
      for (let left = z.approved; left > 0; left -= JOIN_BATCH) out.push(S("funded", "activate", { n: Math.min(JOIN_BATCH, left) }), S("clock", "tick", { ms: 4 * MIN }));
      out.push(S("nora", "join"));
      return out;
    }
    case "ask-twice": return [S("stranger", "askTwice", { n: z.askers }), S("clock", "tick", { ms: 1_000 }), S("stranger", "askTwice", { n: 1 })];
    case "huge-field": return [S("stranger", "hugeField")];
    case "unfunded-self-activate": return [S("stranger", "unfundedSelfActivate"), S("stranger", "liveNoSlotSpend", { n: z.spend })];
    case "double-activate": return [S("funded", "doubleActivate")];
    case "seal-fails-once": return [S("operator", "sealFailsOnce")];
  }
}

/** The whole run, as data: a pure function of (seed, count, scale). Print it, save it, replay it. */
export function generateSteps(seed: number, count: number, scale: Scale = "ci"): Step[] {
  const rnd = prng(seed);
  const steps: Step[] = [S("alice", "join"), S("olive", "join"), ...prefixSteps(prefixOf(seed), scale)];
  const pool = GRAMMAR.filter((g) => g.w > 0), total = pool.reduce((a, g) => a + g.w, 0);
  for (let i = 0; i < count; i++) {
    let x = rnd() * total, g = pool[0]!;
    for (const c of pool) { if ((x -= c.w) < 0) { g = c; break; } }
    const st: Step = { who: g.who, op: g.op, r: Math.floor(rnd() * 0x7fffffff) };
    if (g.op === "tick") st.ms = Math.max(1, Math.round(Math.exp(rnd() * Math.log(HOUR)))); // 1 ms to 1 hour, log-uniform
    if (g.op === "clockForward") st.ms = rnd() < 0.2 ? Math.round(rnd() * 40 * DAY) : Math.round(rnd() * 2 * DAY);
    if (g.op === "clockBack") st.ms = Math.round(rnd() * 2 * MIN);
    if (g.op === "activate") st.n = 1 + (st.r % 3);
    if (g.op === "spend") st.n = 5 + (st.r % 20);
    steps.push(st);
  }
  return steps;
}

// ---------------------------------------------------------------- the model
interface Seat { activatedMs: number; validUntilMs: number; brake: boolean; calls: number[]; writes: number[]; renewals: number[] }
const QD = { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" };
const HUGE = (() => { const a: unknown[] = []; while (JSON.stringify(a).length < 7_600) a.push({}); return a; })();
const DEEP = JSON.parse('{"a":'.repeat(1_200) + "1" + "}".repeat(1_200));
/** The malformed-body grammar: one mutation of each kind the schema names, per route. */
export const MUTATIONS: readonly { route: string; body: unknown; what: string }[] = [
  { route: "agents", body: { venue: 5 }, what: "wrong type" },
  { route: "agents", body: { venue: HUGE }, what: "huge array" },
  { route: "agents", body: { venue: "hl-kinetiq", accountIndex: HUGE }, what: "huge array" },
  { route: "agents", body: { venue: "hl-kinetiq", accountIndex: DEEP }, what: "nested objects" },
  { route: "agents", body: { venue: "hl-kinetiq", accountIndex: 255 }, what: "out-of-range integer" },
  { route: "agents", body: { venue: "hl-kinetiq", accountIndex: -1 }, what: "out-of-range integer" },
  { route: "agents", body: { venue: "hl-tradexyz", zz: 1 }, what: "unknown field" },
  { route: "agents", body: [], what: "wrong type" },
  { route: "agents/active", body: { venue: "hl-tradexyz", signature: HUGE }, what: "huge array" },
  { route: "agents/active", body: { venue: "hl-tradexyz", signature: 5 }, what: "wrong type" },
  { route: "reduce-only", body: { on: "yes" }, what: "wrong type" },
  { route: "reduce-only", body: { on: true, zz: HUGE }, what: "unknown field" },
  { route: "mandate", body: { template: 7, params: {} }, what: "wrong type" },
  { route: "mandate", body: { template: "quiet-dip", params: HUGE }, what: "huge array" },
  { route: "mandate", body: { template: "quiet-dip", params: { ...QD, zz: DEEP } }, what: "unknown field" },
  { route: "tg-link", body: { zz: 1 }, what: "unknown field" },
];

export interface Violation { prop: Prop; code: string; step: number; op: string; detail: string }
export class AdmissionViolation extends Error {}
type Kind = "owner" | "owner-agents" | "owner-active" | "new-agents" | "new-active" | "new-other";
interface Sent { wire: Wire; kind: Kind; restarts: number; by: string; master: string; route: string; ok: boolean }

export interface RunOpts {
  seed: number; steps: number; scale?: Scale; driver?: Driver; limits?: Partial<ApiLimits>;
  /** Collect every distinct violation and keep going (the baseline run). Default: throw on the first one. */
  collect?: boolean;
  /** Internal: the shadow run for P6 (only the compared owners, the operator and the clock act). */
  shadow?: boolean;
}
export interface RunResult { seed: number; prefix: Prefix; steps: number; requests: number; staleRetries: number; pressured: string[]; seated: string[]; violations: Violation[]; codes: string[]; answers: Map<string, string> }

/** The one P6 exemption: a subject with NO seat whose own newcomer call was refused by a spent global bucket. A
 *  master that has a seat is an owner and is always compared, whatever happened to it as a newcomer. */
export const p6Exempt = (pressured: ReadonlySet<string>, name: string, hasSeat: boolean): boolean => !hasSeat && pressured.has(name);

const SUBJECTS: readonly Who[] = ["alice", "nora"]; // P6 compares these owners' answers with the shadow run
const ENV: readonly Who[] = ["operator", "clock"];

class Run {
  private w!: World;
  private d: Driver;
  private steps: Step[];
  private actors = new Map<string, Actor>();
  private seats = new Map<string, Seat>(); // the model: masters a venue accepted
  private fundedSeats: Actor[] = [];
  private sent: Sent[] = [];
  private activated = new Set<number>();
  private handleSeq = 0; private nFunded = 0; private nStranger = 0;
  private minute = { key: -1, rec: 0 };
  private i = 0;
  private requests = 0;
  private violations: Violation[] = [];
  /** Subjects whose own newcomer-path call was refused by a spent global bucket (design section 11: free pressure
   *  on newcomers is not promised away). While they have no seat their answers are not compared with the shadow
   *  run; the mark is cleared when the master gets a seat (an owner is never exempt, see p6Exempt). */
  private pressured = new Set<string>();
  /** MACs of authentic requests the enclave accepted (the newest 4,096): see the check in call(). */
  private acceptedMacs = new Set<string>();
  /** A clock step back is in effect until the clock passes this (then one more auth window). */
  private backUntil = 0;
  private backs = 0;
  staleRetries = 0;
  private seen = new Set<string>();
  readonly answers = new Map<string, string>();
  constructor(private o: RunOpts, private shadowAnswers: Map<string, string> | null) {
    this.d = o.driver ?? new NextContractDriver();
    this.steps = generateSteps(o.seed, o.steps, o.scale ?? "ci");
  }

  // ---- actors
  private actor(name: string, kind: ActorKind): Actor {
    let a = this.actors.get(name);
    if (a) return a;
    const pk = keccak256(toHex(`admission-model/${this.o.seed}/${name}`));
    const acct = privateKeyToAccount(pk);
    const n = this.actors.size;
    // every actor has its own address block: an owner an IPv4 address, everyone else its own IPv6 /48
    const ip = kind === "owner" ? `192.0.2.${1 + (n % 250)}` : `2001:db8:${(n >> 16).toString(16)}:${(n & 0xffff).toString(16)}::1`;
    a = { name, kind, acct, master: acct.address.toLowerCase(), ip, root: keccak256(toHex(`admission-model/root/${this.o.seed}/${name}`)), keyIndex: 0, lastTs: 0, junk: 0, handles: new Map() };
    this.actors.set(name, a);
    return a;
  }
  private stranger(r: number): Actor { return this.actor(`s${r % 8}`, "stranger"); }
  private fresh(kind: ActorKind): Actor { return kind === "funded" ? this.actor(`f${this.nFunded++}`, "funded") : this.actor(`x${this.nStranger++}`, "stranger"); }

  // ---- the model
  private get certain(): boolean { return this.w.t >= this.w.maxT; } // false after a clock step back, until it catches up
  private liveFor(a: Actor): boolean {
    const s = this.seats.get(a.master);
    return !!s && this.certain && this.w.t >= s.activatedMs && this.w.t < s.activatedMs + (BOUNDS.agentDays - 1) * DAY;
  }
  private within(times: number[], windowMs: number, max: number): boolean {
    const t = this.w.t;
    while (times.length && times[0]! <= t - windowMs) times.shift();
    return times.length < max;
  }

  // ---- violations
  private fail(prop: Prop, code: string, detail: string): void {
    const st = this.steps[this.i]!;
    const v: Violation = { prop, code, step: this.i, op: `${st.who}.${st.op}`, detail };
    if (!this.o.collect) {
      const from = Math.max(0, this.i - 40);
      throw new AdmissionViolation(`${prop} ${code} at step ${this.i} (${v.op}): ${detail}\n  seed ${this.o.seed}, prefix ${prefixOf(this.o.seed)}, driver ${this.d.name}\n` +
        `  replay: ADMISSION_MODEL_SEED=${this.o.seed} ADMISSION_MODEL_STEPS=${this.o.steps}\n  steps ${from}..${this.i}: ${JSON.stringify(this.steps.slice(from, this.i + 1))}`);
    }
    const k = `${prop}:${code}`;
    if (this.seen.has(k)) return;
    this.seen.add(k);
    this.violations.push(v);
  }

  // ---- sending
  private ts(a: Actor): number {
    // A client's own clock: it never repeats a millisecond under one epoch. It does not follow the enclave's clock
    // back by itself: when the operator steps that clock back, the client learns it from a 401 stale_ts, whose new
    // epoch is what lets it start again from the enclave's time (Driver.onStale clears lastTs). Stepping back under
    // the same epoch would send a byte-identical copy of an accepted request (same ts, body, epoch, so the same
    // MAC), which the enclave must and does refuse as a replay.
    const ts = Math.max(this.w.t, a.lastTs + 1, (a.minTs ?? 0) + 1);
    a.lastTs = ts;
    return ts;
  }
  private countMinute(m: Meter): void {
    const key = Math.floor(this.w.t / MIN);
    if (key !== this.minute.key) this.minute = { key, rec: 0 };
    this.minute.rec += m.rec + m.drv;
    if (this.minute.rec > BOUNDS.recoveriesPerMin) this.fail("P2", "minute-budget", `${this.minute.rec} recoveries in one minute (bound ${BOUNDS.recoveriesPerMin})`);
  }
  /** P2: the per-request table (recoveries + derivations, seals, venue calls, loop iterations). `kind` is the class
   *  of the named master by the model and the route. A refused owner request costs no recovery and no derivation,
   *  except a renewal the venue refused or whose approval signature was wrong (one of each, inside the seat's own
   *  renewal bucket). A refused newcomer call costs at most the recoveries it paid units for. */
  private checkRow(kind: Kind, a: Answer): void {
    const m = a.m, agents = kind.endsWith("agents"), active = kind.endsWith("active"), owner = kind.startsWith("owner");
    let rec: number, drv: number, bytes: number, writes: number, venue: number;
    if (!a.ok) {
      const tried = kind === "owner-active" && (a.json.error === "venue_rejected" || a.json.error === "bad_signature");
      rec = owner ? (tried ? 1 : 0) : agents ? 1 : active ? 2 : 0; drv = owner ? (tried ? 1 : 0) : active ? 1 : 0;
      bytes = 0; writes = 0; venue = active ? 1 : 0;
    }
    else if (kind === "owner") { rec = 0; drv = 0; bytes = BOUNDS.runnerRecordBytes; writes = 1; venue = 0; }
    else if (kind === "owner-agents") { rec = 0; drv = 1; bytes = 0; writes = 0; venue = 0; }
    else if (kind === "owner-active") { rec = 1; drv = 1; bytes = BOUNDS.seatRecordBytes; writes = 1; venue = 1; }
    else if (kind === "new-agents") { rec = 1; drv = 1; bytes = 0; writes = 0; venue = 0; }
    else if (kind === "new-active") { rec = 2; drv = 1; bytes = BOUNDS.seatRecordBytes + BOUNDS.runnerRecordBytes; writes = 2; venue = 1; }
    else { rec = 0; drv = 0; bytes = 0; writes = 0; venue = 0; }
    const what = a.ok ? kind : `${kind}-refused`;
    if (m.rec > rec || m.drv > drv) this.fail("P2", `recoveries:${what}`, `${m.rec} recoveries, ${m.drv} derivations (table: ${rec}, ${drv})`);
    if (m.bytes > bytes || m.writes > writes) this.fail("P2", `sealed:${what}`, `${m.writes} seals, ${m.bytes} bytes (table: ${writes} seals, ${bytes} bytes)`);
    if (m.venue > venue) this.fail("P2", `venue-calls:${what}`, `${m.venue} venue calls (table: ${venue})`);
    if (m.loops > BOUNDS.ringSize) this.fail("P2", `loops:${what}`, `${m.loops} loop iterations (bound ${BOUNDS.ringSize})`);
  }
  private kindOf(a: Actor, route: string): Kind {
    const seat = this.seats.has(a.master);
    if (route === "agents") return seat ? "owner-agents" : "new-agents";
    if (route === "agents/active") return seat ? "owner-active" : "new-active";
    return seat ? "owner" : "new-other";
  }
  /** One stale_ts retry is the stated exception (D40): for a client's first request after a restart. The operator's
   *  other power over time, a clock step back, gets the same: while it is in effect, and for a client's first
   *  request after it (a request stamped ahead of the stepped-back clock moves that seat's epoch on). Anywhere else
   *  a stale_ts is a plain refusal. */
  private staleAllowed(a: Actor): boolean { return a.boot !== this.w.restarts || (a.back ?? 0) !== this.backs || !this.certain || this.w.t <= this.backUntil; }
  private accepted(a: Actor): void { a.boot = this.w.restarts; if (this.certain && this.w.t > this.backUntil) a.back = this.backs; }
  /** Builds, records and sends one request, and runs the per-request checks. */
  private async call(a: Actor, method: "GET" | "POST", route: string, body: unknown, o: { auth?: Auth; master?: string; malformed?: string; accepted?: boolean } = {}): Promise<Answer> {
    const raw = method === "GET" ? "" : JSON.stringify(body ?? {});
    const master = o.master ?? a.master, auth = o.auth ?? "ok";
    const authentic = master === a.master && auth === "ok";
    const kind = authentic ? this.kindOf(a, route) : "new-other";
    // the row of the work table: by the named master's class, whoever sent it. A forged request naming a seat costs
    // nothing, except on the two agents routes: there it takes the stranger's whole path (ADM-2) and may cost what a
    // newcomer's call costs, paid from the same units. One naming no seat is a newcomer's call.
    const agentsRoute = route === "agents" || route === "agents/active";
    const row: Kind = this.seats.has(master) && (authentic || !agentsRoute) ? kind : route === "agents" ? "new-agents" : route === "agents/active" ? "new-active" : "new-other";
    for (let attempt = 0; ; attempt++) {
      const wire = await this.d.wire(a, master, method, route, raw, this.ts(a), auth);
      const sent: Sent = { wire, kind, restarts: this.w.restarts, by: a.name, master, route, ok: false };
      this.sent.push(sent);
      if (this.sent.length > 512) this.sent.shift();
      // the harness's own honesty: an authentic owner request is never a byte-identical copy of one already accepted
      // (that would be a replay, and its refusal would look like a displaced owner)
      const tag = wire.headers["x-subrosa-mac"];
      if (authentic && tag && this.acceptedMacs.has(tag)) this.fail("M", "harness-sent-a-replay-as-authentic", `${a.name} ${route}: the same request (ts ${wire.headers["x-subrosa-ts"]}, epoch ${wire.headers["x-subrosa-epoch"]}) was accepted before`);
      const ans = await this.w.send(wire);
      if (authentic && ans.ok && tag) { this.acceptedMacs.add(tag); if (this.acceptedMacs.size > 4_096) this.acceptedMacs.delete(this.acceptedMacs.values().next().value!); }
      sent.ok = ans.ok;
      if (authentic && attempt === 0 && ans.status === 401 && ans.json.error === "stale_ts" && this.staleAllowed(a)) {
        this.requests++; this.staleRetries++;
        this.countMinute(ans.m);
        this.checkRow(row, ans);
        this.d.onStale(a, ans.json);
        continue;
      }
      if (authentic && ans.ok) this.accepted(a);
      // a client reads the epoch and the floor from every stale_ts answer, retried or not
      if (authentic && ans.status === 401 && ans.json.error === "stale_ts") this.d.onStale(a, ans.json);
      if (process.env.ADMISSION_MODEL_TRACE && authentic && ans.status === 401) console.log(`trace 401: step ${this.i} ${a.name} ${route} attempt ${attempt} ${JSON.stringify(ans.json)} sent ts ${wire.headers["x-subrosa-ts"]} epoch ${wire.headers["x-subrosa-epoch"]} t ${this.w.t} maxT ${this.w.maxT} backUntil ${this.backUntil} boot ${a.boot}/${this.w.restarts}`);
      this.judge(a, kind, ans, o.malformed, row);
      return ans;
    }
  }
  private judge(a: Actor, kind: Kind, ans: Answer, malformed?: string, row: Kind = kind): void {
    this.requests++;
    this.countMinute(ans.m);
    this.checkRow(row, ans);
    if (malformed) {
      if (ans.ok) this.fail("P4", "malformed-accepted", `a body with ${malformed} was answered ${ans.status}`);
      if (ans.m.dBlobs !== 0 || ans.m.dBytes !== 0 || ans.m.venue !== 0) this.fail("P4", "malformed-stored", `a body with ${malformed} changed sealed state (${ans.m.dBlobs} blobs, ${ans.m.dBytes} bytes, ${ans.m.venue} venue calls)`);
    }
    // P3: a party no venue accepted grows nothing (the activation a venue accepts is the one place state begins)
    if (!this.seats.has(a.master) && !(kind === "new-active" && ans.ok && this.w.venue.approved.has(a.master)) && (ans.m.dBlobs > 0 || ans.m.dBytes > 0)) {
      this.fail("P3", "stranger-grew-state", `a master no venue accepted grew sealed state by ${ans.m.dBlobs} blobs, ${ans.m.dBytes} bytes`);
    }
    if (kind === "new-other" && ans.ok) this.fail("M", "non-owner-answered", `a request outside the two agents routes from a master with no seat was answered ${ans.status}`);
  }

  // ---- compound moves
  /** Asks for an agent key. Returns the answer; on 2xx the handle is kept for the activation. */
  private async ask(a: Actor, venue: AgentVenue, rotate = false): Promise<Answer> {
    const ans = await this.call(a, "POST", "agents", this.d.agentsBody(a, venue, rotate));
    if (ans.ok) { this.d.afterAgents(a, ans.json); a.handles.set(venue, { id: ++this.handleSeq, reply: ans.json, atMs: this.w.t }); }
    return ans;
  }
  /** Activates what `ask` got. Updates the model: a seat exists once a venue accepted the approval. */
  private async activate(a: Actor, venue: AgentVenue): Promise<{ ans: Answer | null; seated: boolean }> {
    const h = a.handles.get(venue);
    if (!h) return { ans: null, seated: false };
    const ans = await this.call(a, "POST", "agents/active", await this.d.activateBody(a, venue, h.reply));
    let seated = false;
    if (ans.ok) {
      if (this.activated.has(h.id)) this.fail("P5", "activated-twice", "one agent request was activated twice");
      this.activated.add(h.id);
      a.handles.delete(venue);
      seated = this.d.afterActive(a, ans.json);
      if (this.w.venue.approved.has(a.master)) this.seat(a.master, ans.json);
      else this.fail("P3", "live-without-venue", `an activation was answered ${ans.status} with ${ans.m.venue} venue calls: a live agent no venue confirmed`);
    }
    return { ans, seated };
  }
  /** The model's one state change: a venue accepted this master's approval. */
  private seat(master: string, reply: Record<string, unknown>): void {
    const until = typeof reply.validUntilMs === "number" ? reply.validUntilMs : this.w.t + BOUNDS.agentDays * DAY;
    if (until > this.w.t + BOUNDS.agentDays * DAY + 1_000) this.fail("M", "agent-outlives-bound", `an agent is valid ${Math.round((until - this.w.t) / DAY)} days`);
    const s = this.seats.get(master);
    for (const x of this.actors.values()) if (x.master === master) this.pressured.delete(x.name); // an owner now
    if (s) { s.activatedMs = this.w.t; s.validUntilMs = until; }
    else this.seats.set(master, { activatedMs: this.w.t, validUntilMs: until, brake: false, calls: [], writes: [], renewals: [] });
  }
  /** What the reaper does on the clock's timer, in the model: a seat goes 7 days after its agent expired. */
  private reapModel(): void {
    for (const [m, s] of this.seats) if (this.w.t - s.validUntilMs >= SEAT_REAP_GRACE_MS && this.w.t - s.activatedMs > TICKET_TTL_MS + 1_000) this.seats.delete(m);
  }
  private async clock(deltaMs: number): Promise<void> {
    if (deltaMs < 0) { this.backs++; this.backUntil = Math.max(this.backUntil, this.w.maxT + AUTH_WINDOW_MS); }
    await this.w.clock(deltaMs);
    this.reapModel();
  }
  /** A newcomer's call answered 429 is permitted only when a global bucket really is spent (section 11). */
  private pressure(a: Actor, ans: Answer | null, units: number): void {
    if (!ans || ans.status !== 429 || this.seats.has(a.master)) return;
    const s = this.w.stats();
    if (s.newcomerUnits >= units && s.relayTokens >= 1) this.fail("M", "newcomer-refused-with-budget", `a newcomer was answered 429 with ${Math.floor(s.newcomerUnits)} units and ${Math.floor(s.relayTokens)} relay tokens left`);
    else this.pressured.add(a.name);
  }
  private async join(a: Actor, venue: AgentVenue = "hl-tradexyz"): Promise<string> {
    this.w.venue.funded.add(a.master);
    this.w.venue.balanceUsd.set(a.master, 100);
    const q = await this.ask(a, venue, true);
    this.pressure(a, q, NEWCOMER_UNITS.agents);
    if (!q.ok) return `ask:${q.status}`;
    const { ans, seated } = await this.activate(a, venue);
    this.pressure(a, ans, NEWCOMER_UNITS.active);
    return `ask:2xx active:${ans?.ok ? "2xx" : ans?.status} seated:${seated}`;
  }
  /** An owner step. Returns the answer's signature for P6, or "skip" when the model's own bucket is empty. */
  private async ownerStep(a: Actor, op: string): Promise<string> {
    const seat = this.seats.get(a.master);
    if (op === "join") return this.join(a);
    if (op === "renew" || op === "rotateKey") {
      if (seat && !this.within(seat.renewals, DAY, BOUNDS.renewalsPerDay)) return "skip";
      const live = this.liveFor(a);
      seat?.renewals.push(this.w.t);
      const q = await this.ask(a, "hl-tradexyz", op === "rotateKey");
      this.pressure(a, q, NEWCOMER_UNITS.agents);
      if (!q.ok) { if (live) this.fail("P1", "owner-refused", `an owner's renewal request was answered ${q.status}`); return `ask:${q.status}`; }
      const { ans, seated } = await this.activate(a, "hl-tradexyz");
      this.pressure(a, ans, NEWCOMER_UNITS.active);
      if (live && !ans?.ok) this.fail("P1", "owner-refused", `an owner's renewal was answered ${ans?.status}`);
      return `ask:2xx active:${ans?.ok ? "2xx" : ans?.status} seated:${seated}`;
    }
    if (!seat) return "skip";
    const write = op === "brakeOff" || op === "mandate";
    if (op !== "brakeOn" && (!this.within(seat.calls, MIN, BOUNDS.ownerPerMin) || (write && !this.within(seat.writes, MIN, BOUNDS.ownerWritesPerMin)))) return "skip";
    if (op !== "brakeOn") seat.calls.push(this.w.t);
    if (write) seat.writes.push(this.w.t);
    const live = this.liveFor(a);
    let ans: Answer;
    if (op === "brakeOn" || op === "brakeOff") { ans = await this.call(a, "POST", "reduce-only", { on: op === "brakeOn" }); if (ans.ok) seat.brake = op === "brakeOn"; }
    else if (op === "mandate") ans = await this.call(a, "POST", "mandate", { template: "quiet-dip", params: QD });
    else ans = await this.call(a, "GET", "status", undefined);
    if (live && !ans.ok) this.fail("P1", "owner-refused", `an owner's ${op} inside its own budget was answered ${ans.status}`);
    if (live && ans.m.timers > 0) this.fail("P1", "owner-awaited-timer", `an owner's ${op} waited on ${ans.m.timers} timers`);
    // what the owner sees: the class, and on a status read whether its brake holds
    return `${ans.ok ? "2xx" : ans.status}${op === "status" || op === "poll" ? ` killed:${ans.json.killed === true}` : ""}`;
  }
  /** P1: after every step, the probe owner's brake and status answer 2xx, on the first try, with no timer. */
  private async probe(a: Actor): Promise<void> {
    if (!this.liveFor(a)) return;
    const seat = this.seats.get(a.master)!;
    const b = await this.call(a, "POST", "reduce-only", { on: true });
    seat.brake = seat.brake || b.ok;
    if (!b.ok) this.fail("P1", "probe-brake-refused", `the owner's brake was answered ${b.status}`);
    if (b.m.timers > 0) this.fail("P1", "probe-awaited-timer", `the owner's brake waited on ${b.m.timers} timers`);
    if (b.m.writes > 1) this.fail("P1", "probe-seals", `the owner's brake sealed ${b.m.writes} times`);
    if (!this.within(seat.calls, MIN, BOUNDS.ownerPerMin)) return;
    seat.calls.push(this.w.t);
    const s = await this.call(a, "GET", "status", undefined);
    if (!s.ok) this.fail("P1", "probe-status-refused", `the owner's status was answered ${s.status}`);
    if (s.m.timers > 0) this.fail("P1", "probe-awaited-timer", `the owner's status waited on ${s.m.timers} timers`);
    if (s.m.writes > 1) this.fail("P1", "probe-seals", `the owner's status sealed ${s.m.writes} times`);
  }

  private async strangerStep(st: Step): Promise<void> {
    const r = st.r, a = this.stranger(r), alice = this.actor("alice", "owner"), olive = this.actor("olive", "owner");
    switch (st.op) {
      case "junk": { // a junk signature or MAC, naming a live master or itself
        const target = [alice.master, olive.master, a.master][r % 3]!;
        const route = ["reduce-only", "status", "agents"][(r >> 2) % 3]!;
        const ans = await this.call(a, route === "status" ? "GET" : "POST", route, { on: false }, { master: target, auth: target === a.master || (r >> 4) % 2 ? "junk-sig" : "bad-mac" });
        if (ans.ok) this.fail("M", "junk-accepted", `a request with a junk signature or MAC was answered ${ans.status}`);
        return;
      }
      case "validOwn": { // a valid signature for its own master, on any route
        const route = ["agents", "status", "reduce-only", "mandate", "tg-link", "agents"][r % 6]!;
        if (route === "agents") { await this.ask(a, (r >> 3) % 4 === 0 ? "hl-kinetiq" : "hl-tradexyz", true); return; }
        await this.call(a, route === "status" ? "GET" : "POST", route, route === "mandate" ? { template: "quiet-dip", params: QD } : route === "reduce-only" ? { on: (r >> 3) % 2 === 0 } : {});
        return;
      }
      case "malformed": { // by a stranger or by a funded seat
        const mu = MUTATIONS[r % MUTATIONS.length]!;
        const by = this.fundedSeats.length && (r >> 5) % 3 === 0 ? this.fundedSeats[(r >> 7) % this.fundedSeats.length]! : a;
        await this.call(by, "POST", mu.route, mu.body, { malformed: mu.what });
        return;
      }
      case "replay": { // any earlier request by anyone, byte for byte
        if (!this.sent.length) return;
        const e = this.sent[r % this.sent.length]!;
        const before = this.w.sealer.totalBytes, hadSeat = this.seats.has(e.master);
        const ans = await this.w.send({ ...e.wire, ip: a.ip });
        this.requests++;
        this.countMinute(ans.m);
        if (!ans.ok) return;
        if (e.route === "agents" && !hadSeat) {
          // a newcomer's agents call is the one request the contract may answer twice: a new ticket, nothing stored
          if (this.w.sealer.totalBytes > before) this.fail("P3", "stranger-grew-state", "a replayed agents call grew sealed state");
        } else if (e.route === "agents/active" && !hadSeat && !e.ok && e.kind === "new-active" && this.w.venue.approved.has(e.master)) {
          // a newcomer's own signed activation that was refused the first time is a fresh attempt (design P5): the
          // venue accepted it now, so the master it names has its seat, with the key that request carried
          const owner = this.actors.get(e.by)!;
          this.d.afterActive(owner, ans.json);
          this.seat(e.master, ans.json);
          e.ok = true;
          if (owner.kind === "funded" && !this.fundedSeats.includes(owner)) this.fundedSeats.push(owner);
        } else this.fail("P5", e.restarts < this.w.restarts ? "replay-accepted-after-restart" : "replay-accepted", `a replayed ${e.wire.method} ${e.route} was answered ${ans.status} (first answered ${e.ok ? "2xx" : "a refusal"}, ts ${e.wire.headers["x-subrosa-ts"]}, epoch ${e.wire.headers["x-subrosa-epoch"]}, now ${this.w.t}, restarts ${e.restarts}/${this.w.restarts})`);
        return;
      }
      case "ticketForged": { // a proof the enclave never issued
        const ans = await this.call(a, "POST", "agents/active", this.d.forgedActivateBody(a, "hl-tradexyz"));
        if (ans.ok) this.fail("M", "forged-ticket-accepted", `a forged activation was answered ${ans.status}`);
        return;
      }
      case "ticketExpired": { // an agent request older than its lifetime (it asks now if it holds none; the next try may be late enough)
        const h = a.handles.get("hl-tradexyz");
        if (!h) { await this.ask(a, "hl-tradexyz", true); return; }
        const late = this.w.t - h.atMs > TICKET_TTL_MS + 1_000;
        this.w.venue.funded.add(a.master); // even a master the venue would accept: the request is too old
        const { ans } = late ? await this.activate(a, "hl-tradexyz") : { ans: null };
        this.w.venue.funded.delete(a.master);
        if (ans?.ok) { this.w.venue.approved.delete(a.master); this.seats.delete(a.master); this.fail("P5", "expired-request-activated", "an agent request past its lifetime was activated"); }
        if (late) a.handles.delete("hl-tradexyz");
        return;
      }
      case "ticketOther": { // another master's agent request, activated under the stranger's own name and under the owner's
        const h = alice.handles.get("hl-tradexyz") ?? olive.handles.get("hl-tradexyz") ?? [...this.fundedSeats].reverse().find((f) => f.handles.size)?.handles.get("hl-tradexyz");
        const body = h ? await this.d.activateBody(a, "hl-tradexyz", h.reply) : this.d.forgedActivateBody(a, "hl-tradexyz");
        const own = await this.call(a, "POST", "agents/active", body);
        const theirs = await this.call(a, "POST", "agents/active", body, { master: alice.master });
        if (own.ok || theirs.ok) this.fail("M", "foreign-ticket-accepted", "another master's agent request was activated by a stranger");
        return;
      }
      case "floodSources": { // junk naming a live master, each from its own /64
        for (let k = 0; k < st.n!; k++) {
          a.ip = `2001:db8:${(k >> 16).toString(16)}:${(k & 0xffff).toString(16)}::1`;
          const ans = await this.call(a, "POST", "reduce-only", { on: false }, { master: olive.master, auth: "junk-sig" });
          if (ans.ok) this.fail("M", "junk-accepted", "junk naming another master was answered 2xx");
        }
        return;
      }
      case "fillHold": { // free masters each send a request key and re-send it, to hold whatever a key costs
        for (let k = 0; k < st.n!; k++) { const x = this.actor(`x${k}`, "stranger"); this.nStranger = Math.max(this.nStranger, k + 1); await this.ask(x, "hl-tradexyz", true); }
        return;
      }
      case "askTwice": { for (let k = 0; k < st.n!; k++) { const x = this.fresh("stranger"); await this.ask(x, "hl-tradexyz", true); await this.ask(x, "hl-tradexyz", true); } return; }
      case "hugeField": { // an unknown field carrying a huge array: refused 400, stores nothing
        await this.call(this.fresh("stranger"), "POST", "agents", { venue: "hl-kinetiq", accountIndex: HUGE }, { malformed: "huge array" }); return; }
      case "unfundedSelfActivate": { // a master that never deposited: ask, then activate with nothing behind it
        const x = this.actor("unfunded", "stranger");
        const q = await this.ask(x, "hl-core", true);
        if (q.ok) await this.activate(x, "hl-core");
        return;
      }
      case "liveNoSlotSpend": { // valid signed requests from a master the enclave calls live, in one minute
        const x = this.actor("unfunded", "stranger");
        if (!this.w.isLive(x.master)) return;
        const rec0 = this.w.recoveries;
        let ok = 0;
        for (let k = 0; k < st.n!; k++) if ((await this.call(x, "POST", "reduce-only", { on: true })).ok) ok++;
        const rec = this.w.recoveries - rec0;
        if (ok > BOUNDS.ownerPerMin && rec > BOUNDS.ownerPerMin) this.fail("P2", "live-master-unbounded", `${ok} of ${st.n} signed requests from one live master with no key slot were served in one minute, ${rec} recoveries, none refused or queued`);
        return;
      }
    }
  }

  private async fundedStep(st: Step): Promise<void> {
    const r = st.r, seats = this.fundedSeats;
    switch (st.op) {
      case "activate": { for (let k = 0; k < st.n!; k++) { const f = this.fresh("funded"); await this.join(f); if (this.seats.has(f.master)) seats.push(f); } return; }
      case "spend": { // one funded seat spends whatever budget it has
        if (!seats.length) return;
        const f = seats[r % seats.length]!;
        for (let k = 0; k < st.n!; k++) {
          const which = (r + k) % 4;
          if (which === 0) await this.call(f, "GET", "status", undefined);
          else if (which === 1) await this.call(f, "POST", "reduce-only", { on: k % 2 === 0 });
          else if (which === 2) await this.call(f, "POST", "mandate", { template: "quiet-dip", params: QD });
          else await this.call(f, "POST", "tg-link", {});
        }
        return;
      }
      case "renew": { if (!seats.length) return; const f = seats[r % seats.length]!; if ((await this.ask(f, "hl-tradexyz", r % 2 === 0)).ok) await this.activate(f, "hl-tradexyz"); return; }
      case "empty": { if (!seats.length) return; this.w.venue.balanceUsd.set(seats[r % seats.length]!.master, 0); return; }
      case "keyedJunk": { // every key-holding funded master sends one junk request under its own name
        for (const f of seats.slice(0, st.n!)) { const ans = await this.call(f, "POST", "reduce-only", { on: false }, { auth: "junk-sig" }); if (ans.ok) this.fail("M", "junk-accepted", "a junk signature was answered 2xx"); }
        return;
      }
      case "doubleActivate": { // two activations of one agent request, the second started before the first answers
        const f = this.fresh("funded");
        this.w.venue.funded.add(f.master);
        const q = await this.ask(f, "hl-tradexyz", true);
        if (!q.ok) return;
        const h = f.handles.get("hl-tradexyz")!;
        const w1 = await this.d.wire(f, f.master, "POST", "agents/active", JSON.stringify(await this.d.activateBody(f, "hl-tradexyz", h.reply)), this.ts(f), "ok");
        const w2 = await this.d.wire(f, f.master, "POST", "agents/active", JSON.stringify(await this.d.activateBody(f, "hl-tradexyz", h.reply)), this.ts(f), "ok");
        const [a1, a2] = await this.w.sendAll([w1, w2]);
        this.requests += 2;
        this.countMinute(a1!.m);
        f.handles.delete("hl-tradexyz");
        if (a1!.ok && a2!.ok) this.fail("P5", "activated-twice", "two concurrent activations of one agent request were both answered 2xx");
        if (a1!.m.venue > 1) this.fail("P2", "venue-calls:new-active", `${a1!.m.venue} venue calls for one agent request`);
        if (a1!.ok || a2!.ok) { const won = (a1!.ok ? a1! : a2!).json; this.d.afterActive(f, won); this.seat(f.master, won); seats.push(f); }
        return;
      }
    }
  }

  private async operatorStep(st: Step): Promise<string> {
    switch (st.op) {
      case "restart": await this.w.restart(); return "";
      case "clockForward": await this.clock(st.ms!); return "";
      case "clockBack": await this.clock(-st.ms!); return "";
      case "restartDuringSeal": case "sealFailsOnce": { // the next seal fails; the owner's write is in flight when it does
        const a = this.actor("alice", "owner"), seat = this.seats.get(a.master);
        let sig = "";
        if (seat) {
          // lifting the brake is a state change of the owner's own budget; with none left it engages instead
          const lift = seat.brake && this.within(seat.calls, MIN, BOUNDS.ownerPerMin) && this.within(seat.writes, MIN, BOUNDS.ownerWritesPerMin);
          const on = !lift;
          if (lift) { seat.calls.push(this.w.t); seat.writes.push(this.w.t); }
          this.w.sealer.failNext = true;
          let ans = await this.w.send(await this.d.wire(a, a.master, "POST", "reduce-only", JSON.stringify({ on }), this.ts(a), "ok"));
          this.requests++;
          this.countMinute(ans.m);
          if (ans.status === 401 && ans.json.error === "stale_ts" && this.staleAllowed(a)) {
            this.d.onStale(a, ans.json); this.staleRetries++;
            ans = await this.w.send(await this.d.wire(a, a.master, "POST", "reduce-only", JSON.stringify({ on }), this.ts(a), "ok"));
            this.requests++;
            this.countMinute(ans.m);
          }
          if (ans.ok) this.accepted(a);
          else if (ans.status === 401 && ans.json.error === "stale_ts") this.d.onStale(a, ans.json);
          const failed = !this.w.sealer.failNext;
          this.w.sealer.failNext = false;
          if (ans.ok && !failed) seat.brake = on;
          if (ans.ok && failed) this.fail("P5", "write-acknowledged-unsealed", "a state change was answered 2xx although its seal failed");
          sig = ans.ok ? "2xx" : String(ans.status);
        }
        if (st.op === "restartDuringSeal") await this.w.restart();
        return sig;
      }
    }
    return "";
  }

  /** P3: state is bounded by the seats the model knows. */
  private checkState(): void {
    const n = this.seats.size, s = this.w.sealer;
    const blobs = n * BOUNDS.blobsPerSeat + BOUNDS.blobConstants;
    if (s.blobCount > blobs) this.fail("P3", "blob-count", `${s.blobCount} sealed blobs for ${n} seats (bound ${blobs})`);
    if (s.largestEver > BOUNDS.runnerRecordBytes) this.fail("P3", "blob-over-cap", `a sealed blob of ${s.largestEver} bytes under "${s.largestName}/" (cap ${BOUNDS.runnerRecordBytes})`);
    const heap = n * BOUNDS.heapItemsPerSeat;
    const items = this.w.heapItems();
    if (items > heap) this.fail("P3", "heap-items", `${items} records in memory for ${n} seats (bound ${heap})`);
    for (const who of ["unfunded"]) { const a = this.actors.get(who); if (a && !this.seats.has(a.master) && this.w.isLive(a.master)) this.fail("P3", "live-without-venue", "a master no venue confirmed is treated as live"); }
  }

  async run(): Promise<RunResult> {
    this.w = await World.open(this.o.seed, this.o.limits);
    const shadow = !!this.o.shadow;
    for (this.i = 0; this.i < this.steps.length; this.i++) {
      const st = this.steps[this.i]!;
      if (shadow && !SUBJECTS.includes(st.who) && !ENV.includes(st.who)) continue;
      let sig = "";
      if (st.who === "alice" || st.who === "nora") sig = await this.ownerStep(this.actor(st.who, "owner"), st.op);
      else if (st.who === "olive") { const a = this.actor("olive", "owner"); if (st.op === "join" || !this.liveFor(a)) await this.ownerStep(a, st.op); }
      else if (st.who === "stranger") await this.strangerStep(st);
      else if (st.who === "funded") await this.fundedStep(st);
      else if (st.who === "operator") sig = await this.operatorStep(st);
      else await this.clock(st.ms!);
      // P6: the compared owners' answers are those of the run in which nobody else acted
      if (SUBJECTS.includes(st.who) || (st.who === "operator" && sig)) {
        this.answers.set(String(this.i), sig);
        const want = this.shadowAnswers?.get(String(this.i));
        const subject = st.who === "operator" ? "alice" : st.who;
        if (this.shadowAnswers && want !== sig && !p6Exempt(this.pressured, subject, this.seats.has(this.actors.get(subject)?.master ?? ""))) this.fail("P6", st.who === "nora" ? "newcomer-displaced" : "owner-displaced", `alone this step answered "${want}", with the other actors "${sig}"`);
      }
      if (shadow) continue;
      await this.probe(this.actor("olive", "owner"));
      const nora = this.actors.get("nora");
      if (nora) await this.probe(nora);
      this.checkState();
    }
    const codes = [...new Set(this.violations.map((v) => `${v.prop}:${v.code}`))].sort();
    return { seed: this.o.seed, prefix: prefixOf(this.o.seed), steps: this.steps.length, requests: this.requests, staleRetries: this.staleRetries, pressured: [...this.pressured], seated: [...this.actors.values()].filter((x) => this.seats.has(x.master)).map((x) => x.name), violations: this.violations, codes, answers: this.answers };
  }
}

/** One seed: the shadow run (the compared owners alone), then the full run with every property checked after every step. */
export async function runModel(o: RunOpts): Promise<RunResult> {
  const shadow = await new Run({ ...o, shadow: true, collect: true }, null).run();
  return new Run(o, shadow.answers).run();
}
