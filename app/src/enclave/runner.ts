// Runner: one pass for every master every 60 s.
// venue reads (adapters) -> mandate rules (10) -> gates + sdk dispose -> sdk plan (sealed seed) -> due children to the
// venue adapter -> every step appended to the replay log. Exits are never gated: reduce-only intents pass the kill
// switch, read failures and clock skew; only an expired key (which cannot sign) stops them, and status reports it.
import { nyTime } from "../../../sdk/src/calendar";
import { heldOn, posKey, type BookState, type Intent } from "../../../sdk/src/policy";
import { compile, settleRule, type MarketView, type Obligation, type Rule, type RuleState } from "../mandate/rules";
import type { Mandate } from "../mandate/parse";
import { VENUE_MARKETS, heldStockExposure, routeOf, venueMarketId, type Network, type PerpVenue } from "../mandate/markets";
import { weekOf } from "../mandate/time";
import type { VenueAdapter, VenueOrder } from "../venues/types";
import type { SpotVenue } from "../venues/elysium-spot";
import { HlApiKeeper, IntentNonces, type KeeperBackend } from "../venues/keeper";
import { PROVIDER_UNSET, redact, sanitize, type EnabledProposer, type Proposer } from "../mandate/proposer";
import { sha256Hex, utcDay } from "./canon";
import { childrenFor, decide, seedCommit, sliceSeed, venueLegs, type EngineConfig, type Gates } from "./engine";
import type { ReplayLog } from "./replay";
import { BOOK_RECORD_MAX_BYTES, recordWriter, RUNNER_RECORD_MAX_BYTES, type RecordWriter } from "./records";
import { fromUtf8, type Sealer } from "./sealer";
import { assertVenueSigner, type AgentVenue, type KeyVault, type VenueSigner } from "./vault";

export const TICK_MS = 60_000;
const SPOT = "elysium-spot";
export const MAX_RETRIES = 2; //          R10: a failed child is retried at most twice, then dropped
export const MAX_SKEW_MS = 5_000;
export const EXPIRY_WARN_MS = 3 * 86_400_000;
/** r2-policy-03: a venue whose key lapsed counts at its last good equity for this long after that read, no longer.
 *  Its cash can leave without the enclave seeing it (the user withdraws directly), so after the grace it is unknown. */
export const RUNNER_PREFIX = "runner/";
export const BOOK_PREFIX = "book/";
/** D38: a venue account under this, with no position and no order, has nothing to trade and nothing to brake. */
export const MIN_SEAT_USD = 10;
export const LAPSE_GRACE_MS = 2 * TICK_MS;

/** The day cap is the vault's rolling one (AgentVault BUCKET and SLOTS): new risk is booked in 3-hour buckets and the
 *  cap applies to the current bucket plus the 8 before it, so room comes back 24 to 27 hours after it was used, not at
 *  00:00 UTC. A bucket leaving the window stays counted for DAY_SKEW_MS more, so a chain clock that runs behind this
 *  one never sees more used than the runner does. */
export const DAY_BUCKET_MS = 3 * 3_600_000;
export const DAY_SLOTS = 9;
export const DAY_SKEW_MS = 5 * 60_000;
export const dayBucket = (ms: number): number => Math.floor(ms / DAY_BUCKET_MS);
/** A booking key is a bucket number. Keys sealed before the rolling cap were UTC days ("2026-11-18"): such a day's
 *  figure is read as spent in its last bucket, the latest it can have been. */
const keyBucket = (k: string): number => (k.includes("-") ? dayBucket(Date.parse(`${k}T00:00:00Z`) + 86_400_000 - 1) : Number(k));

export interface KillSwitch { global: boolean; masters: Set<string> } // reduce-only, D17

export interface Pending {
  id: string; masterId: string; venue: AgentVenue; market: string; side: "long" | "short"; reduceOnly: boolean;
  leverage: number; usd: number; atMs: number; clientId: `0x${string}`;
  /** New risk only: the day-cap buckets (dayBucket, as strings) this child's USD is reserved against: its planned
   *  bucket, plus the next one when it could be sent after the boundary. Records sealed before the rolling cap hold
   *  UTC days here; absent on records sealed before this field existed: then [utcDay(atMs)]. */
  resDays?: string[];
  /** The rule whose intent planned this child; its fills are read back by clientId (simplification 2). */
  rule?: string;
}
export interface Resting { venue: AgentVenue; market: string; clientId: string; reduceOnly: boolean; rule?: string }
/** A child that reached (or may have reached) the venue and whose fill is not read back yet. */
export interface Unread {
  clientId: string; venue: AgentVenue; reduceOnly: boolean; usd: number; sentMs: number; ioc: boolean;
  /** USD of this child's fills already counted. */
  counted: number;
  rule?: string;
  /** New risk: the day-cap bucket its USD is booked on; the unfilled part is given back once read (r3-r3_runner_policy-04). */
  day?: string;
}

export interface MasterState {
  masterId: string; network: Network; mandate: Mandate | null; ruleState: Record<string, RuleState>;
  peakEquityUsd: number; lastEquityUsd: number;
  newRiskByDay: Record<string, number>; // day-cap bucket -> new-risk USD reserved by children that may be sent in it
  week: string; weekSpentUsd: number;
  userBrake: boolean; //                  the user's own reduce-only (lifted only by the same user's signed request)
  posByVenue: Record<string, Record<string, number>>; // last good read: venue -> symbol -> signed USD
  /** Last good equity read per venue. Absent on records sealed before this field existed. */
  eqByVenue?: Record<string, number>;
  /** r2-policy-03: when each eqByVenue value was read (ms). Absent = read before this field existed (no grace). */
  eqAtByVenue?: Record<string, number>;
  /** Whether every active venue's equity was known on the last tick (RC4). Absent = unknown until the first tick. */
  equityKnown?: boolean;
  pending: Pending[]; resting: Resting[];
  /** RC5: shorts opened by a replaced mandate's rules, closed (reduce-only, every tick) until they read flat. */
  mustClose?: Obligation[];
  /** Simplification 2: USD each rule's own children filled (new risk = opened, reduce-only = closed), from the venue's
   *  fills by clientId. Absent on records sealed before this field existed. */
  own?: Record<string, { opened: number; closed: number }>;
  /** Children sent (or maybe sent) whose fills are read on the next good tick. */
  unread?: Unread[];
  /** Counts mandates set; the sealed book names the one its rule state belongs to (see CORE_KEYS). */
  ruleSeq?: number;
}

/** One master is sealed as two records, so that what an owner's request changes is always one small write:
 *   runner/<master>  the core: what the owner sets (mandate, brake) and the few numbers that go with them. At most
 *                    RUNNER_RECORD_MAX_BYTES; its size depends on the mandate alone, never on trading.
 *   book/<master>    everything the tick keeps (queued children, rule state, last reads). Written by the tick only.
 *  A new mandate resets the rule state in memory at once and on disk at the next tick; until then the sealed book
 *  still names the old mandate (`ruleFor`), and a restart in between drops its rule state for that reason. */
const CORE_KEYS = ["masterId", "network", "mandate", "userBrake", "mustClose", "peakEquityUsd", "lastEquityUsd", "ruleSeq"] as const;
type Core = Pick<MasterState, (typeof CORE_KEYS)[number]>;
type Book = Omit<MasterState, (typeof CORE_KEYS)[number]> & { ruleFor: number };
function splitState(m: MasterState): { core: Core; book: Book } {
  const core: Record<string, unknown> = {}, book: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m)) ((CORE_KEYS as readonly string[]).includes(k) ? core : book)[k] = v;
  book.ruleFor = m.ruleSeq ?? 0;
  return { core: core as unknown as Core, book: book as unknown as Book };
}
const emptyBook = (): Omit<Book, "ruleFor"> => ({ ruleState: {}, newRiskByDay: {}, week: "", weekSpentUsd: 0, posByVenue: {}, pending: [], resting: [] });

export interface FeedSnapshot {
  prices: Record<string, number>; highs20d: Record<string, number>;
  /** Exposure held outside the HL venues the runner reads (none in W1; the W2 vault spot path adds it here). The
   *  master's own HIP-3 stock-perp longs are added by the runner from its position reads. */
  stockExposureUsd?: Record<string, number>;
  venueTimeMs?: Partial<Record<AgentVenue, number>>;
  /** Board line 79: highs come from the market feed; a stock missing one gets nothing new. */
  strict?: boolean;
  /** Price feed (todo 19): a reason when `symbol` has no fresh, venue-matched quote for new risk; null to allow.
   *  Never consulted for reduce-only intents, so a stale price never holds back a close. */
  refuseNewRisk?: (venue: AgentVenue, symbol: string, usedPx?: number) => string | null;
  /** FS-1: reduce prices from each order venue's own quote; a mandate bound to a venue is priced from its entry. */
  pricesByVenue?: Partial<Record<AgentVenue, Record<string, number>>>;
  /** P-H-03: symbols whose market reads as halted on its venue (no book). A rule's close on one waits ("halted"). */
  halted?: string[];
}
export interface Feeds { snapshot(masterId: string, nowMs: number): Promise<FeedSnapshot> }
/** Production default until the price feed lands: no data, so rules open nothing (closes still run on positions). */
export const emptyFeeds: Feeds = { snapshot: async () => ({ prices: {}, highs20d: {}, stockExposureUsd: {} }) };

export type AdapterFactory = (masterId: string, venue: AgentVenue, signer: VenueSigner, rec: { accountIndex?: number }) => VenueAdapter;

export interface RunnerOpts {
  vault: KeyVault; log: ReplayLog; sealer: Sealer; kill: KillSwitch; config: EngineConfig;
  adapters: AdapterFactory; feeds?: Feeds; network: Network;
  /** Rows 46/48/61: the keeper backend every child goes through. Unset: backend 1, the direct Hyperliquid API (W1). */
  keeper?: KeeperBackend;
  /** Row 66 (Backend B:17-19): "mandate -> LLM proposes Intent -> policy.dispose()". Its suggestions take the same path
   *  as template intents (price gate, decide/dispose, slicer). Unset: no model path (tests, tools); the enclave sets it. */
  proposer?: Proposer | EnabledProposer;
  /** Claim 3 (Backend B:122): Elysium spot children go to AgentVault.swap through this (registry-checked per child).
   *  Unset: the venue counts as having no key, so every spot intent is refused key_expired (fail closed). */
  spot?: SpotVenue;
  ioTimeoutMs?: number; childTif?: VenueOrder["tif"]; persist?: boolean;
  /** Called for every log line the runner would print. Never receives key material. */
  logLine?: (s: string) => void;
}

export interface TickResult { nowMs: number; masters: number; intents: number; allow: number; clip: number; reject: number; sent: number; failed: number; cancelled: number }

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((res, rej) => { const t = setTimeout(() => rej(new Error("timeout")), ms); p.then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); }); });

const errCode = (e: unknown): string => {
  const m = e instanceof Error ? e.message : String(e);
  return /timeout/i.test(m) ? "timeout" : "adapter_error";
};

const HL_API_KEEPER = new HlApiKeeper();

export class Runner {
  private masters = new Map<string, MasterState>();
  private rules = new Map<string, Rule[]>();
  private adapters = new Map<string, VenueAdapter>();
  private nonces: IntentNonces | null = null;
  private llmUnsetSaid = false;
  private seedKey: Uint8Array | null = null;
  private writer!: RecordWriter<Core>;
  private bookWriter!: RecordWriter<Book>;
  private dirty = new Set<string>();
  private bookDue = new Set<string>();
  private flushing = new Map<string, Promise<void>>();
  /** Digests of each master's core and book as last sealed, so only what changed is sealed. */
  private saved = new Map<string, [string, string]>();
  private configHashP: Promise<`0x${string}`> | null = null;
  lastTickMs = 0;

  private constructor(private o: RunnerOpts) {}

  static async open(o: RunnerOpts): Promise<Runner> {
    const r = new Runner(o);
    r.seedKey = await o.sealer.deriveKey("slice-seed/v1");
    r.writer = recordWriter<Core>(o.sealer, RUNNER_PREFIX, RUNNER_RECORD_MAX_BYTES);
    r.bookWriter = recordWriter<Book>(o.sealer, BOOK_PREFIX, BOOK_RECORD_MAX_BYTES);
    if (o.persist !== false) {
      // two records per master; what belongs to a master with no seat any more (reaped while down) is removed
      for (const name of await o.sealer.list(BOOK_PREFIX)) if (!o.vault.hasActive(name.slice(BOOK_PREFIX.length))) await o.sealer.remove(name);
      for (const name of await o.sealer.list(RUNNER_PREFIX)) {
        const id = name.slice(RUNNER_PREFIX.length);
        if (!o.vault.hasActive(id)) { await o.sealer.remove(name); continue; }
        const rawCore = fromUtf8(await o.sealer.unseal(name));
        const core = JSON.parse(rawCore) as Core;
        if (core.masterId !== id) throw new Error("bad runner record");
        let rawBook = "";
        let book: Omit<Book, "ruleFor"> & { ruleFor?: number } = emptyBook();
        if (await o.sealer.has(BOOK_PREFIX + id)) { rawBook = fromUtf8(await o.sealer.unseal(BOOK_PREFIX + id)); book = JSON.parse(rawBook) as Book; }
        const { ruleFor, ...rest } = book;
        const m = { ...rest, ...core } as MasterState;
        if (ruleFor !== (core.ruleSeq ?? 0)) m.ruleState = {}; // the book was sealed under an earlier mandate
        r.masters.set(id, m);
        r.saved.set(id, [sha256Hex(rawCore), rawBook ? sha256Hex(rawBook) : ""]);
      }
    }
    return r;
  }

  get killSwitch(): KillSwitch { return this.o.kill; }
  get seedKeyForReplay(): Uint8Array { return this.seedKey!; }

  /** Seals this one master's core record (at most RUNNER_RECORD_MAX_BYTES; the writer throws above it) through a
   *  per-master write-behind that always writes the latest state, or removes its records when the master is gone.
   *  `book`: also its trading book (the tick asks for that; a request never does). The caller that made a change
   *  awaits its own seal. Nothing here is O(masters). */
  save(masterId: string, book = false): Promise<void> {
    if (this.o.persist === false) return Promise.resolve();
    const id = masterId.toLowerCase();
    this.dirty.add(id);
    if (book) this.bookDue.add(id);
    let p = this.flushing.get(id);
    if (!p) {
      p = this.flush(id).finally(() => { if (this.flushing.get(id) === p) this.flushing.delete(id); });
      this.flushing.set(id, p);
    }
    return p;
  }
  private async flush(id: string): Promise<void> {
    await Promise.resolve();
    while (this.dirty.has(id)) {
      this.dirty.delete(id);
      const withBook = this.bookDue.delete(id);
      const m = this.masters.get(id);
      try {
        if (!m) { this.saved.delete(id); await this.o.sealer.remove(RUNNER_PREFIX + id); await this.o.sealer.remove(BOOK_PREFIX + id); continue; }
        const { core, book } = splitState(m);
        const was = this.saved.get(id) ?? ["", ""];
        const cd = sha256Hex(JSON.stringify(core)), bd = sha256Hex(JSON.stringify(book));
        if (cd !== was[0]) { await this.writer.write(id, core); this.saved.set(id, [cd, (this.saved.get(id) ?? was)[1]]); }
        if (withBook && bd !== was[1]) { await this.bookWriter.write(id, book); this.saved.set(id, [(this.saved.get(id) ?? was)[0], bd]); }
      } catch (e) { this.dirty.add(id); if (withBook) this.bookDue.add(id); throw e; }
    }
  }
  /** After a tick: seals only the masters whose state changed, core and book. */
  private async saveChanged(ms: MasterState[]): Promise<void> {
    if (this.o.persist === false) return;
    for (const m of ms) {
      if (this.masters.get(m.masterId) !== m) continue;
      const { core, book } = splitState(m), was = this.saved.get(m.masterId);
      if (was && was[0] === sha256Hex(JSON.stringify(core)) && was[1] === sha256Hex(JSON.stringify(book))) continue;
      try { await this.save(m.masterId, true); } catch (e) { this.say(`ALERT runner_record_not_saved error=${e instanceof Error ? e.name : "error"}`); }
    }
  }
  /** The seat was reaped: the runner forgets the master and removes its record. */
  drop(masterId: string): void {
    const id = masterId.toLowerCase();
    if (!this.masters.delete(id)) return;
    for (const k of [...this.adapters.keys()]) if (k.startsWith(`${id}|`)) this.adapters.delete(k);
    this.o.vault.dropSigners(id);
    void this.save(id).catch(() => this.say("ALERT runner_record_not_removed"));
  }
  /** D38, asked by the reaper only while the enclave is full: true when a fresh read of every venue this master has
   *  an agent on shows under MIN_SEAT_USD, no position, and the runner holds no order or obligation for it. A read
   *  that fails, an expired key (it cannot be read as this agent) and anything in flight all answer false. */
  async venueDead(masterId: string, nowMs: number): Promise<boolean> {
    const m = this.master(masterId);
    if (!m) return false;
    if (m.pending.length || m.resting.length || m.mustClose?.length || m.unread?.length) return false;
    const recs = this.o.vault.records(m.masterId);
    if (!recs.length) return false;
    for (const r of recs) {
      if (r.validUntilMs === null || r.validUntilMs <= nowMs) continue; // an expired agent is the 7-day rule's business
      try {
        const [pos, eq] = await this.readVenue(m, r.venue, nowMs, this.o.ioTimeoutMs ?? 10_000);
        if (!(eq < MIN_SEAT_USD) || pos.some((p) => p.sizeUsd !== 0)) return false;
      } catch { return false; }
    }
    return recs.some((r) => r.validUntilMs !== null && r.validUntilMs > nowMs);
  }

  master(masterId: string): MasterState | undefined { return this.masters.get(masterId.toLowerCase()); }
  ensureMaster(masterId: string): MasterState {
    const id = masterId.toLowerCase();
    let m = this.masters.get(id);
    if (!m) {
      m = { masterId: id, network: this.o.network, mandate: null, ruleState: {}, peakEquityUsd: 0, lastEquityUsd: 0, newRiskByDay: {},
        week: "", weekSpentUsd: 0, userBrake: false, posByVenue: {}, pending: [], resting: [] };
      this.masters.set(id, m);
    }
    return m;
  }
  /** A new mandate (signed by the user) also resets the drawdown peak: the user's reset for drawdown_kill. */
  async setMandate(masterId: string, mandate: Mandate): Promise<void> {
    const m = this.ensureMaster(masterId);
    // RC5: a hedge the old rules opened is never abandoned: carry it as a must-close into the new mandate
    const carry: Obligation[] = [...(m.mustClose ?? [])];
    for (const r of this.ruleSet(m)) for (const o of r.obligations?.(m.ruleState[r.id] ?? r.initial()) ?? []) carry.push(o);
    m.mustClose = carry.filter((o, i) => carry.findIndex((x) => x.venue === o.venue && x.market === o.market) === i);
    m.mandate = mandate; m.ruleState = {}; m.peakEquityUsd = m.lastEquityUsd; m.ruleSeq = (m.ruleSeq ?? 0) + 1;
    await this.save(masterId);
  }
  async setUserBrake(masterId: string, on: boolean): Promise<void> { this.ensureMaster(masterId).userBrake = on; await this.save(masterId); }
  killed(masterId: string): boolean {
    const m = this.master(masterId);
    return this.o.kill.global || this.o.kill.masters.has(masterId.toLowerCase()) || !!m?.userBrake;
  }

  private ruleSet(m: MasterState): Rule[] {
    if (!m.mandate) return [];
    let r = this.rules.get(m.mandate.hash);
    if (!r) { r = compile(m.mandate); this.rules.set(m.mandate.hash, r); }
    return r;
  }

  private symbolOf(net: Network, venue: AgentVenue, market: string): string {
    const map = VENUE_MARKETS[net][venue as PerpVenue];
    for (const [sym, id] of Object.entries(map)) if (id === market) return sym;
    return market;
  }
  private marketId(net: Network, venue: AgentVenue, sym: string): string {
    return venueMarketId(net, venue as PerpVenue, sym) ?? sym;
  }

  private keyState(m: MasterState, venue: AgentVenue, nowMs: number): "ok" | "expired" {
    // Elysium spot: no HL agent; the spot venue is usable when it is configured and the master has a vault
    if ((venue as string) === SPOT) return this.o.spot?.ready(m.masterId) ? "ok" : "expired";
    const r = this.o.vault.record(m.masterId, venue);
    return r && r.active && r.validUntilMs !== null && r.validUntilMs > nowMs ? "ok" : "expired";
  }

  private async adapter(m: MasterState, venue: AgentVenue, nowMs: number): Promise<VenueAdapter> {
    const rec = this.o.vault.record(m.masterId, venue)!;
    const k = `${m.masterId}|${venue}|${rec.seq}`;
    let a = this.adapters.get(k);
    if (!a) {
      const s = await this.o.vault.signer(m.masterId, venue, nowMs);
      assertVenueSigner(s, venue); // R8: the reporter key can never reach an adapter
      a = this.o.adapters(m.masterId, venue, s, { accountIndex: rec.accountIndex });
      this.adapters.set(k, a);
    }
    return a;
  }

  /** Conservative book view: a pending add counts, a pending reduction does not (it may fail). */
  /** Keyed per venue and market (posKey): a long on one venue and a short on another are two positions, never netted. */
  private bookPositions(m: MasterState): Record<string, number> {
    const pos: Record<string, number> = {};
    for (const [venue, byVenue] of Object.entries(m.posByVenue)) for (const [s, u] of Object.entries(byVenue)) if (u !== 0) pos[posKey(venue, s)] = u;
    for (const p of m.pending) {
      const signed = (p.side === "long" ? 1 : -1) * p.usd;
      const k = posKey(p.venue, p.market);
      const v = pos[k] ?? 0;
      if (p.reduceOnly) continue;
      if (v === 0 || Math.sign(v) === Math.sign(signed)) pos[k] = v + signed;
    }
    return pos;
  }

  /** New-risk USD inside the rolling window a send at or after `nowMs` is counted in: every bucket the vault would
   *  still count now, plus everything reserved for later buckets (a child decided now can be sent in any of them). */
  private dayUsed(m: MasterState, nowMs: number): number {
    const oldest = dayBucket(nowMs - DAY_SKEW_MS) - DAY_SLOTS;
    let used = 0;
    for (const [k, v] of Object.entries(m.newRiskByDay)) if (keyBucket(k) > oldest) used += v;
    return Math.round(used * 100) / 100;
  }

  private reserve(m: MasterState, day: string, usd: number): void {
    m.newRiskByDay[day] = Math.max(0, Math.round(((m.newRiskByDay[day] ?? 0) + usd) * 100) / 100);
  }

  /** Moves a due new-risk child's reservation onto the bucket it is actually sent in. False when the rolling window
   *  has no room left there: the child is then not sent, so new risk sent per master inside any window the vault
   *  counts never exceeds dayCapUsd. */
  private settleDay(m: MasterState, p: Pending, nowMs: number): boolean {
    const send = String(dayBucket(nowMs));
    const held = p.resDays ?? [utcDay(p.atMs)];
    for (const k of held) if (k !== send) this.reserve(m, k, -p.usd);
    p.resDays = [send];
    if (held.includes(send)) return true;
    if (this.dayUsed(m, nowMs) + p.usd > this.o.config.policy.dayCapUsd + 0.001) { p.resDays = []; return false; }
    this.reserve(m, send, p.usd);
    return true;
  }

  private say(s: string) { this.o.logLine?.(s); }

  /** r3-r3_runner_policy-04: gives a new-risk child's day-cap booking back when it is definitely not on the venue
   *  (refused, dropped, cancelled) or, once read back, for the part that did not fill. Only what filled stays booked. */
  private release(m: MasterState, days: string[], usd: number): void {
    for (const day of days) this.reserve(m, day, -usd);
  }
  private releasePending(m: MasterState, p: Pending): void {
    if (p.reduceOnly) return;
    this.release(m, p.resDays ?? [utcDay(p.atMs)], p.usd);
    p.resDays = [];
  }

  /** Simplification 2: reads the venue's fills for this master's unread children, by clientId only (never the net
   *  position). An IOC child is final after one read; a resting one is read until it leaves the book. False when the
   *  read failed: the venue then counts as not read this tick. */
  private async readOwnFills(m: MasterState, v: AgentVenue, nowMs: number, io: number): Promise<boolean> {
    const mine = (m.unread ?? []).filter((u) => u.venue === v);
    if (!mine.length) return true;
    let fills: { usd: number; clientId?: string }[];
    try {
      const a = await this.adapter(m, v, nowMs);
      fills = await withTimeout(a.fills(Math.min(...mine.map((u) => u.sentMs)) - TICK_MS), io);
    } catch (e) {
      await this.o.log.append({ nowMs, masterId: m.masterId, kind: "event", inputs: null, decision: null, children: [], venueResults: [{ venue: v, fills: errCode(e) }] });
      return false;
    }
    const byId = new Map<string, number>();
    for (const f of fills) if (f.clientId) byId.set(f.clientId.toLowerCase(), (byId.get(f.clientId.toLowerCase()) ?? 0) + f.usd);
    const done = new Set<Unread>();
    for (const u of mine) {
      const total = Math.min(u.usd, Math.round((byId.get(u.clientId.toLowerCase()) ?? 0) * 100) / 100);
      const delta = Math.max(0, Math.round((total - u.counted) * 100) / 100);
      u.counted += delta;
      if (u.rule !== undefined && delta > 0) {
        const o = ((m.own ??= {})[u.rule] ??= { opened: 0, closed: 0 });
        if (u.reduceOnly) o.closed = Math.round((o.closed + delta) * 100) / 100; else o.opened = Math.round((o.opened + delta) * 100) / 100;
      }
      if (u.ioc || !m.resting.some((r) => r.clientId === u.clientId)) {
        done.add(u);
        if (!u.reduceOnly && u.day !== undefined && u.usd - u.counted > 0) this.release(m, [u.day], Math.round((u.usd - u.counted) * 100) / 100);
      }
    }
    m.unread = (m.unread ?? []).filter((u) => !done.has(u));
    return true;
  }

  /** What each rule's own orders did (MarketView.own): filled USD, and whether any is queued, resting or unread. */
  private ownView(m: MasterState): Record<string, { opened: number; closed: number; inFlight: boolean }> {
    const out: Record<string, { opened: number; closed: number; inFlight: boolean }> = {};
    const at = (id: string) => (out[id] ??= { opened: m.own?.[id]?.opened ?? 0, closed: m.own?.[id]?.closed ?? 0, inFlight: false });
    for (const id of Object.keys(m.own ?? {})) at(id);
    for (const x of [...m.pending, ...m.resting, ...(m.unread ?? [])]) if (x.rule !== undefined) at(x.rule).inFlight = true;
    return out;
  }

  /** Simplification 2: the rules whose hedge open was tried HEDGE_MAX_TRIES times without a fill (for status). */
  hedgeNotices(masterId: string): string[] {
    const m = this.master(masterId);
    return m ? Object.entries(m.ruleState).filter(([, s]) => s.gaveUp === true).map(([id]) => id).sort() : [];
  }

  async tick(nowMs: number): Promise<TickResult> {
    const res: TickResult = { nowMs, masters: 0, intents: 0, allow: 0, clip: 0, reject: 0, sent: 0, failed: 0, cancelled: 0 };
    const cfgHash = await (this.configHashP ??= this.o.log.putConfig(this.o.config));
    // r2-venues-02: the pass is scheduled across masters, never one master's whole turn after another's: (1) every
    // master's queued closes and owed closes, from the last good read; (2) reads, rules and decisions, with reduce-only
    // children sent at once; (3) new-risk sends. Each phase starts one master further on every tick (round-robin), so
    // no master's closes wait behind other masters' reads or new risk, and the shared budget sees closes first.
    const all = [...this.masters.values()];
    const start = all.length ? this.rr++ % all.length : 0;
    const order = [...all.slice(start), ...all.slice(0, start)];
    const each = async (f: (m: MasterState) => Promise<void>) => {
      for (const m of order) {
        try { await f(m); } catch (e) { this.say(`tick master=${m.masterId} error=${e instanceof Error ? e.name : "error"}`); }
      }
    };
    res.masters = order.length;
    await each((m) => this.closesFirst(m, nowMs, cfgHash, res));
    await each((m) => this.tickMaster(m, nowMs, cfgHash, res));
    await each((m) => this.sendDue(m, nowMs, res, "new-risk"));
    this.lastTickMs = nowMs;
    await this.saveChanged(order);
    return res;
  }

  /** Reads still running after their timeout, by master|venue: a new read for the same pair waits for that one to
   *  settle (the venue counts as unread meanwhile), so abandoned reads can never pile up. */
  private inflight = new Set<string>();
  /** r2-venues-02: where the next pass starts (round-robin across masters). */
  private rr = 0;

  /** One bounded read of a venue's positions and equity. On timeout the read's signal is aborted (adapters that accept
   *  a signal stop the request) and the pair stays busy until the abandoned promise settles. */
  private async readVenue(m: MasterState, v: AgentVenue, nowMs: number, io: number): Promise<[{ market: string; sizeUsd: number }[], number]> {
    const k = `${m.masterId}|${v}`;
    if (this.inflight.has(k)) throw new Error("previous read still running");
    const a = await this.adapter(m, v, nowMs) as VenueAdapter & { positions(signal?: AbortSignal): Promise<{ market: string; sizeUsd: number }[]>; equityUsd(signal?: AbortSignal): Promise<number> };
    const ctrl = new AbortController();
    const p = Promise.all([a.positions(ctrl.signal), a.equityUsd(ctrl.signal)]);
    this.inflight.add(k);
    void p.then(() => this.inflight.delete(k), () => this.inflight.delete(k));
    try { return await withTimeout(p, io); } catch (e) { ctrl.abort(); throw e; }
  }

  /** Nothing to do for this master without venue reads: no mandate, nothing owed, queued or resting. */
  private idle(m: MasterState): boolean {
    return !m.mandate && !(m.mustClose?.length) && m.pending.length === 0 && m.resting.length === 0 && !(m.unread?.length);
  }

  /** r2-venues-02 phase 1: closes that need no fresh read. Queued reduce-only children that are due, then closes owed
   *  by a replaced mandate, sized from the last good read (reduce-only, so an oversize close only clips). Gates as for
   *  any close: the kill switch, read failures and skew never hold it; only an expired key (it cannot sign) does. */
  private async closesFirst(m: MasterState, nowMs: number, cfgHash: `0x${string}`, res: TickResult): Promise<void> {
    if (this.idle(m)) return;
    await this.sendDue(m, nowMs, res, "reduce-only");
    if (!m.mustClose?.length) return;
    const seed = sliceSeed(this.seedKey!, m.masterId, nowMs);
    const g = { killed: this.killed(m.masterId), readFailed: {}, expired: {}, skew: () => false };
    for (const o of m.mustClose) {
      const held = heldOn(this.bookPositions(m), o.venue, o.market);
      // P-H-03: a market that read as halted last tick waits for this tick's feed (phase 2 sends it once it trades)
      if (!(held < 0) || this.keyState(m, o.venue, nowMs) !== "ok" || o.status === "halted") continue;
      await this.closeOnce(m, { venue: o.venue, market: o.market, side: "long", notionalUsd: Math.abs(held), leverage: 1, reduceOnly: true, maintMarginFrac: 0 }, nowMs, cfgHash, seed, g, res);
    }
    await this.sendDue(m, nowMs, res, "reduce-only");
  }

  private async tickMaster(m: MasterState, nowMs: number, cfgHash: `0x${string}`, res: TickResult): Promise<void> {
    const io = this.o.ioTimeoutMs ?? 10_000;
    // saves the shared venue request budget: a master with no mandate and nothing in flight is not read at all
    if (this.idle(m)) return;
    const recs = this.o.vault.records(m.masterId).filter((r) => r.active);
    const venues = recs.map((r) => r.venue);
    const readFailed: Partial<Record<AgentVenue, boolean>> = {};
    const expired: Partial<Record<AgentVenue, boolean>> = {};
    let equity = 0;
    for (const v of venues) {
      if (this.keyState(m, v, nowMs) === "expired") { expired[v] = true; continue; }
      try {
        const [pos, eq] = await this.readVenue(m, v, nowMs, io);
        const byVenue: Record<string, number> = {};
        for (const p of pos) { const s = this.symbolOf(m.network, v, p.market); byVenue[s] = (byVenue[s] ?? 0) + p.sizeUsd; }
        m.posByVenue[v] = byVenue;
        (m.eqByVenue ??= {})[v] = eq;
        (m.eqAtByVenue ??= {})[v] = nowMs;
        equity += eq;
      } catch (e) {
        readFailed[v] = true;
        await this.o.log.append({ nowMs, masterId: m.masterId, kind: "event", inputs: null, decision: null, children: [], venueResults: [{ venue: v, read: errCode(e) }] });
      }
    }
    // RC4: equity is known only when every active venue was read this tick. A venue whose key lapsed counts at its last
    // good equity only if it held nothing at its last read, and (r2-policy-03) only for LAPSE_GRACE_MS after that read:
    // its cash can be withdrawn unseen. Past the grace its equity is unknown (no new risk on any venue, closes still
    // run) and a flat venue's last cash leaves the peak, so withdrawn cash never props up the drawdown stop on renewal.
    let known = venues.length > 0;
    for (const v of venues) {
      if (!expired[v]) { if (readFailed[v]) known = false; continue; }
      const flat = Object.values(m.posByVenue[v] ?? {}).every((u) => u === 0);
      const last = m.eqByVenue?.[v];
      const at = m.eqAtByVenue?.[v];
      if (flat && last !== undefined && at !== undefined && nowMs - at <= LAPSE_GRACE_MS) { equity += last; continue; }
      known = false;
      // a venue that held positions keeps its share of the peak (its losses must still show when it is renewed)
      if (flat && last !== undefined && (at === undefined || nowMs - at > LAPSE_GRACE_MS)) {
        m.peakEquityUsd = Math.max(0, Math.round((m.peakEquityUsd - Math.max(0, last)) * 100) / 100);
        delete m.eqByVenue![v];
        if (m.eqAtByVenue) delete m.eqAtByVenue[v];
      }
    }
    m.equityKnown = known;
    for (const v of venues) if (!expired[v] && !readFailed[v] && !(await this.readOwnFills(m, v, nowMs, io))) readFailed[v] = true;
    if (known) { m.lastEquityUsd = equity; m.peakEquityUsd = Math.max(m.peakEquityUsd, equity); }

    const feed = await (this.o.feeds ?? emptyFeeds).snapshot(m.masterId, nowMs).catch(() => null);
    const skew = (v: AgentVenue) => { const t = feed?.venueTimeMs?.[v]; return t !== undefined && Math.abs(t - nowMs) > MAX_SKEW_MS; };
    const week = weekOf(nyTime(nowMs).date);
    if (m.week !== week) { m.week = week; m.weekSpentUsd = 0; }
    const killed = this.killed(m.masterId);

    // D17: kill on -> resting and queued non-reduce-only orders are cancelled; reduce-only stays
    if (killed) await this.cancelNewRisk(m, nowMs, "kill_switch", res);
    for (const v of venues) if (expired[v]) await this.dropVenue(m, v, nowMs, "key_expired", res);

    const seed = sliceSeed(this.seedKey!, m.masterId, nowMs);
    const g = { killed, readFailed, expired, skew };
    // RC5: closes owed by a replaced mandate go first, every tick, until the position reads flat (never price-gated)
    const owed = new Set<string>();
    for (const o of m.mustClose ?? []) {
      const held = heldOn(this.bookPositions(m), o.venue, o.market);
      if (!(held < 0)) continue;
      owed.add(posKey(o.venue, o.market));
      // P-H-03: a halted market takes no order: the close stays owed with status "halted" and goes out the first tick
      // the market trades again. Only a halt read in this tick's feed holds it (no feed: the close is sent).
      if (feed?.halted?.includes(o.market)) { o.status = "halted"; continue; }
      delete o.status;
      await this.closeOnce(m, { venue: o.venue, market: o.market, side: "long", notionalUsd: Math.abs(held), leverage: 1, reduceOnly: true, maintMarginFrac: 0 }, nowMs, cfgHash, seed, g, res);
    }
    if (m.mustClose) m.mustClose = m.mustClose.filter((o) => owed.has(posKey(o.venue, o.market)));

    if (m.mandate && feed) {
      // FS-1: a mandate bound to one venue (quiet dip, weekend hedge) decides on that venue's own prices
      const bound = (m.mandate.params as { venue?: AgentVenue } | null)?.venue;
      const prices = (bound !== undefined ? feed.pricesByVenue?.[bound] : undefined) ?? feed.prices;
      // holdings: the master's own HIP-3 stock-perp longs from this tick's reads. A venue not read this tick leaves its
      // holdings UNKNOWN (never empty or zero): the rules hedge what was read and the runner records the rest.
      const positions = this.bookPositions(m);
      const unread = venues.filter((v) => readFailed[v] || expired[v]).sort();
      const held = heldStockExposure(positions, unread, { network: m.network, venues });
      const stockExposureUsd = { ...held };
      for (const [k, u] of Object.entries(feed.stockExposureUsd ?? {})) stockExposureUsd[k] = Math.round(((stockExposureUsd[k] ?? 0) + u) * 100) / 100;
      const view = { nowMs, prices, highs20d: feed.highs20d, stockExposureUsd, positions, weekSpentUsd: m.weekSpentUsd,
        ...(feed.strict ? { strict: true } : {}),
        ...(feed.halted?.length ? { halted: feed.halted } : {}),
        own: this.ownView(m),
        // r3-r3_runner_policy-02: venues not read this tick; a hedge rule makes no decision from their stale book
        stale: unread };
      /** One path for template and model intents: closes level-triggered, new risk behind the price gate, then
       *  decideOne (policy dispose, slicer). Returns whether the intent was accepted. */
      const routeIntent = async (intent: Intent, rule?: string): Promise<boolean> => {
        if (intent.reduceOnly) { await this.closeOnce(m, intent, nowMs, cfgHash, seed, g, res, rule); return true; }
        // RC5 (r1-prices-03): the price gate and the decision run before the rule's state is committed
        const refused = owed.has(posKey(intent.venue, intent.market)) ? "closing a replaced mandate's position"
          : (feed.refuseNewRisk?.(intent.venue as AgentVenue, intent.market, prices[intent.market]) ?? null);
        if (refused) {
          res.intents++; res.reject++;
          await this.o.log.append({ nowMs, masterId: m.masterId, kind: "event", inputs: null, decision: null, children: [],
            venueResults: [{ venue: intent.venue, market: intent.market, side: intent.side, refused: owed.has(posKey(intent.venue, intent.market)) ? refused : `price: ${refused}` }] });
          return false;
        }
        return this.decideOne(m, intent, nowMs, cfgHash, seed, g, res, rule);
      };
      for (const r of this.ruleSet(m)) {
        const prev = m.ruleState[r.id] ?? r.initial();
        const out = r.evaluate(view, prev);
        if (out.unknown?.length) {
          // the decision saw only the venues that were read; what the others hold is unknown and not hedged
          this.say(`holdings unknown master=${m.masterId} rule=${r.id} venues=${out.unknown.join(",")}`);
          await this.o.log.append({ nowMs, masterId: m.masterId, kind: "event", inputs: null, decision: null, children: [], venueResults: [{ rule: r.id, holdings: "unknown", venues: out.unknown }] });
        }
        const accepted: boolean[] = [];
        for (const intent of out.intents) accepted.push(await routeIntent(intent, r.id));
        const next = settleRule(r, prev, out, accepted);
        m.ruleState = { ...m.ruleState, [r.id]: next };
        if (next.gaveUp === true && prev.gaveUp !== true) {
          // simplification 2: the open was tried HEDGE_MAX_TRIES times and never filled; status shows it (hedgeNotices)
          this.say(`hedge gave up master=${m.masterId} rule=${r.id}`);
          await this.o.log.append({ nowMs, masterId: m.masterId, kind: "event", inputs: null, decision: null, children: [], venueResults: [{ rule: r.id, hedge: "gave_up" }] });
        }
      }
      await this.proposeWithModel(m, view, routeIntent, nowMs);
    }
    // reduce-only now; new risk only after every master's closes (phase 3)
    await this.sendDue(m, nowMs, res, "reduce-only");
  }

  /** Row 66: the model's suggestions for this master, from the redacted view only, each through routeIntent (the same
   *  gate as a template's). A model that fails, hangs or answers junk proposes nothing; templates and closes go on. */
  private async proposeWithModel(m: MasterState, view: MarketView, routeIntent: (i: Intent) => Promise<boolean>, nowMs: number): Promise<void> {
    const p = this.o.proposer;
    if (!p || !m.mandate) return;
    if ((p as EnabledProposer).ready === false) {
      if (!this.llmUnsetSaid) { this.llmUnsetSaid = true; this.say(`${PROVIDER_UNSET}: the model path is on and proposes nothing until a provider is set`); }
      return;
    }
    const ok: Intent[] = [];
    let malformed = 0, failed: string | null = null;
    try {
      const raw: unknown = await withTimeout(p.propose(redact(m.mandate, view)), this.o.ioTimeoutMs ?? 10_000);
      if (!Array.isArray(raw)) malformed++;
      for (const x of Array.isArray(raw) ? raw : []) { const i = sanitize(x); if (i) ok.push(i); else malformed++; }
    } catch (e) { failed = errCode(e); }
    await this.o.log.append({ nowMs, masterId: m.masterId, kind: "event", inputs: null, decision: null, children: [],
      venueResults: [{ llm: p.name, proposed: ok.length, malformed, ...(failed ? { failed } : {}) }] });
    for (const i of ok) await routeIntent(i);
  }

  /** A reduce-only close, level-triggered by its rule: skipped while an earlier close for the same venue and market is
   *  still queued; queued new-risk children that would re-open that position are dropped first. */
  private async closeOnce(m: MasterState, intent: Intent, nowMs: number, cfgHash: `0x${string}`, seed: string, g: Parameters<Runner["decideOne"]>[5], res: TickResult, rule?: string): Promise<void> {
    const same = (p: Pending) => p.venue === intent.venue && p.market === intent.market;
    if (m.pending.some((p) => p.reduceOnly && same(p))) return;
    const stale = m.pending.filter((p) => !p.reduceOnly && same(p) && p.side !== intent.side);
    if (stale.length) {
      m.pending = m.pending.filter((p) => !stale.includes(p));
      for (const p of stale) this.releasePending(m, p);
      res.cancelled += stale.length;
      await this.o.log.append({ nowMs, masterId: m.masterId, kind: "cancel", inputs: null, decision: null, children: [], venueResults: stale.map((p) => ({ clientId: p.clientId, dropped: "closing" })) });
    }
    await this.decideOne(m, intent, nowMs, cfgHash, seed, g, res, rule);
  }

  /** True when the intent was allowed or clipped and planned into at least one child. */
  private async decideOne(m: MasterState, intent: Intent, nowMs: number, cfgHash: `0x${string}`, seed: string,
    g: { killed: boolean; readFailed: Partial<Record<AgentVenue, boolean>>; expired: Partial<Record<AgentVenue, boolean>>; skew: (v: AgentVenue) => boolean }, res: TickResult, rule?: string): Promise<boolean> {
    res.intents++;
    // Backend §5.2: the gate checks the ids the order signs (core asset id, HIP-3 deployer), resolved from the listings
    if (intent.route === undefined) {
      const route = routeOf(m.network, intent.venue as PerpVenue, intent.market);
      if (route) intent = { ...intent, route };
    }
    const v = intent.venue as AgentVenue;
    const hasKey = this.keyState(m, v, nowMs) === "ok";
    const gates: Gates = { kill: g.killed, keyExpired: !hasKey, readFailed: !!g.readFailed[v], clockSkew: g.skew(v) };
    const book: BookState = { equityUsd: m.lastEquityUsd, peakEquityUsd: m.peakEquityUsd, dayUsedUsd: this.dayUsed(m, nowMs), positions: this.bookPositions(m),
      equityKnown: m.equityKnown === true };
    const d = decide(intent, book, this.o.config, nowMs, gates);
    const legs = venueLegs(d, intent, this.o.config, m.network, (x) => {
      const xv = x as AgentVenue;
      return this.keyState(m, xv, nowMs) === "ok" && !g.readFailed[xv] && !g.expired[xv] && !g.skew(xv);
    });
    const children = childrenFor(d, intent, this.o.config, seed, m.masterId, nowMs, legs);
    const e = await this.o.log.append({ nowMs, masterId: m.masterId, kind: "decide", inputs: { intent, book, configHash: cfgHash, sliceSeedCommit: seedCommit(seed), gates, ...(legs ? { legs } : {}) },
      decision: d, children, venueResults: [] });
    res[d.action]++;
    children.forEach((c, i) => {
      const p: Pending = { id: `${e.hash}:${i}`, masterId: m.masterId, venue: c.venue as AgentVenue, market: intent.market, side: intent.side, reduceOnly: intent.reduceOnly,
        leverage: d.leverage, usd: c.usd, atMs: c.atMs, clientId: `0x${sha256Hex(`${e.hash}|${i}`).slice(2, 34)}` };
      if (rule !== undefined) p.rule = rule;
      if (!intent.reduceOnly) {
        // A child is sent on the first tick at or after atMs, which can fall in the next bucket: reserve it in both.
        p.resDays = [...new Set([String(dayBucket(c.atMs)), String(dayBucket(c.atMs + TICK_MS))])];
        for (const day of p.resDays) this.reserve(m, day, c.usd);
      }
      m.pending.push(p);
    });
    const gone = dayBucket(nowMs - DAY_SKEW_MS) - DAY_SLOTS - 1; // one bucket of slack past the window
    for (const k of Object.keys(m.newRiskByDay)) if (keyBucket(k) < gone) delete m.newRiskByDay[k];
    return children.length > 0;
  }

  private async cancelNewRisk(m: MasterState, nowMs: number, why: string, res: TickResult): Promise<void> {
    const dropped = m.pending.filter((p) => !p.reduceOnly);
    m.pending = m.pending.filter((p) => p.reduceOnly);
    for (const p of dropped) this.releasePending(m, p);
    const results: unknown[] = dropped.map((p) => ({ clientId: p.clientId, dropped: why }));
    const keep: Resting[] = [];
    for (const r of m.resting) {
      if (r.reduceOnly) { keep.push(r); continue; }
      let ok = false;
      try {
        if (this.keyState(m, r.venue, nowMs) === "ok") ok = (await withTimeout((await this.adapter(m, r.venue, nowMs)).cancel(r.market, r.clientId), this.o.ioTimeoutMs ?? 10_000)).ok;
      } catch { ok = false; }
      results.push({ clientId: r.clientId, cancel: ok ? "ok" : "failed" });
      if (!ok) keep.push(r); else res.cancelled++;
    }
    m.resting = keep;
    res.cancelled += dropped.length;
    if (results.length) await this.o.log.append({ nowMs, masterId: m.masterId, kind: "cancel", inputs: null, decision: null, children: [], venueResults: results });
  }

  private async dropVenue(m: MasterState, venue: AgentVenue, nowMs: number, why: string, res: TickResult): Promise<void> {
    const dropped = m.pending.filter((p) => p.venue === venue);
    if (!dropped.length) return;
    m.pending = m.pending.filter((p) => p.venue !== venue);
    for (const p of dropped) this.releasePending(m, p);
    res.cancelled += dropped.length;
    await this.o.log.append({ nowMs, masterId: m.masterId, kind: "cancel", inputs: null, decision: null, children: [], venueResults: dropped.map((p) => ({ clientId: p.clientId, dropped: why })) });
  }

  /** R10: each due child is tried at most 1 + MAX_RETRIES times; a failure drops that child only and its USD is never re-sent. */
  private async sendDue(m: MasterState, nowMs: number, res: TickResult, only?: "reduce-only" | "new-risk"): Promise<void> {
    const pick = (p: Pending) => p.atMs <= nowMs && (only === undefined || p.reduceOnly === (only === "reduce-only"));
    const due = m.pending.filter(pick);
    if (!due.length) return;
    m.pending = m.pending.filter((p) => !pick(p));
    const io = this.o.ioTimeoutMs ?? 10_000;
    for (const p of due) {
      let result: { clientId: string; ok: boolean; code?: string; attempts: number; usd: number; reduceOnly: boolean };
      if (!p.reduceOnly && this.killed(m.masterId)) result = { clientId: p.clientId, ok: false, code: "kill_switch", attempts: 0, usd: p.usd, reduceOnly: false };
      else if (!p.reduceOnly && !this.settleDay(m, p, nowMs)) result = { clientId: p.clientId, ok: false, code: "day_cap", attempts: 0, usd: p.usd, reduceOnly: false };
      else if (this.keyState(m, p.venue, nowMs) !== "ok") result = { clientId: p.clientId, ok: false, code: "key_expired", attempts: 0, usd: p.usd, reduceOnly: p.reduceOnly };
      else if ((p.venue as string) === SPOT) {
        // one attempt: an on-chain swap is never retried blind; a send error may still have landed, so its day-cap
        // booking is kept (fail closed)
        const r = await withTimeout(this.o.spot!.send(m.masterId, { market: p.market, side: p.side === "long" ? "buy" : "sell", usd: p.usd, reduceOnly: p.reduceOnly, clientId: p.clientId }), io)
          .catch((e): { ok: false; code: string; maybeSent: boolean } => ({ ok: false, code: errCode(e), maybeSent: true }));
        result = { clientId: p.clientId, ok: r.ok, code: r.ok ? undefined : r.code, attempts: 1, usd: p.usd, reduceOnly: p.reduceOnly };
        if (!r.ok && !r.maybeSent) this.releasePending(m, p);
      } else {
        const order: VenueOrder = { market: this.marketId(m.network, p.venue, p.market), side: p.side === "long" ? "buy" : "sell", usd: p.usd,
          leverage: p.leverage, reduceOnly: p.reduceOnly, tif: this.o.childTif ?? "Ioc", clientId: p.clientId };
        let attempts = 0, code = "";
        let ok = false, maybeSent = false;
        // one intent nonce per child, reused by its retries (the callback side dedupes by it)
        const nonce = (this.nonces ??= IntentNonces.fromClockMs(nowMs)).next();
        const keeper = this.o.keeper ?? HL_API_KEEPER;
        while (attempts <= MAX_RETRIES && !ok) {
          attempts++;
          try {
            const a = await this.adapter(m, p.venue, nowMs);
            const r = await withTimeout(keeper.submit({ nonce, masterId: m.masterId, venue: a.id, order: { ...order } }, a), io);
            if (r.ok) ok = true; else code = r.code;
          } catch (e) { code = errCode(e); maybeSent = true; } // an error or timeout may still have reached the venue
        }
        result = { clientId: p.clientId, ok, code: ok ? undefined : code, attempts, usd: p.usd, reduceOnly: p.reduceOnly };
        if (ok && order.tif !== "Ioc") m.resting.push({ venue: p.venue, market: order.market, clientId: p.clientId, reduceOnly: p.reduceOnly, ...(p.rule !== undefined ? { rule: p.rule } : {}) });
        // simplification 2: a rule's child (and any new-risk child) that reached or may have reached the venue is read
        // back by clientId on the next good tick: the rule learns what its own orders filled
        if ((ok || maybeSent) && (p.rule !== undefined || !p.reduceOnly)) {
          (m.unread ??= []).push({ clientId: p.clientId, venue: p.venue, reduceOnly: p.reduceOnly, usd: p.usd, sentMs: nowMs, ioc: order.tif === "Ioc", counted: 0,
            ...(p.rule !== undefined ? { rule: p.rule } : {}), ...(!p.reduceOnly && p.resDays?.length ? { day: p.resDays[0] } : {}) });
        } else if (!ok) this.releasePending(m, p); // a definite refusal (ioc_no_match, venue_closed ...): nothing is on the venue
      }
      if (!result.ok && result.attempts === 0) this.releasePending(m, p); // kill switch, day cap, expired key: never sent
      if (result.ok) { res.sent++; if (!p.reduceOnly) m.weekSpentUsd += p.usd; } else res.failed++;
      if (!result.ok) this.say(`child failed master=${m.masterId} venue=${p.venue} code=${result.code}`);
      await this.o.log.append({ nowMs, masterId: m.masterId, kind: "send", inputs: null, decision: null, children: [], venueResults: [{ ...result, parent: p.id, venue: p.venue, market: p.market, side: p.side, atMs: p.atMs }] });
    }
  }

  /** Next pass time from the injected clock only: the last tick, or `nowMs` before the first one. */
  nextRunAt(nowMs: number): number { return (this.lastTickMs || nowMs) + TICK_MS; }
}

let current: Runner | null = null;
export function bindRunner(r: Runner): void { current = r; }
/** Interface entry point: one pass for every master. */
export function tick(nowMs: number): Promise<TickResult> {
  if (!current) throw new Error("runner not bound");
  return current.tick(nowMs);
}
