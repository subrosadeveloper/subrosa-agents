// RC3 (r1-enclave-01, r1-arcus-03): request bounds for the enclave API. Fixed-window counters keyed by client IP
// (an IPv6 client by its /64) and by master. Exits are never limited here: the reduce-only route and the status
// route are exempt from the write buckets, and the enclave has no withdraw or revoke route at all.
import { inRange } from "../region";

export interface ApiLimits {
  bodyMaxBytes: number; //            any /v1/masters body, checked before it is read
  perIpPerMin: number; //             signed routes except reduce-only, for a master with no active agent (after auth)
  perMasterPerMin: number; //         signed writes except reduce-only, for a master with an active agent
  agentsPerMasterPerHour: number; //  POST /agents and /agents/active, per master
  agentsPerIpPerHour: number; //      the same routes, per client IP
  newMastersPerIpPerDay: number; //   first /agents for a master the vault has never seen
  newMastersPerHour: number; //       the same, across every client
  relaysPerMin: number; //            outbound approval posts to venues (createApiKey, approveAgent), global
  pendingTtlMs: number; //            an unactivated agent request expires after this
  brakeLiftsPerMasterPerMin: number; // reduce-only {on:false} per master (engaging the brake is never limited)
  tgLinksPerMasterPerHour: number; // POST /tg-link per master (an active agent is required)
  // r3-enclave-01: a pre-recovery budget for requests that fail auth or name a master with no live agent. A request
  // naming a live master is never turned away before its signature is checked, so strangers sharing an address with a
  // real owner (r2-enclave-04) cannot block it; only its failures are counted.
  preAuthPerIpPerMin: number; //      per client IP (an IPv6 client by its /64)
  preAuthPerNet48PerMin: number; //   per IPv6 /48
  preAuthGlobalPerMin: number; //     across every client
  getsPerMasterPerMin: number; //     signed GETs of a master with a live agent, after auth
  // Todo 25: the pre-auth budgets above do not apply to a master with a request key: its MAC is checked first and junk
  // is refused before any recovery. A correct MAC spends only the key holder's own failure budgets (EV-1r, below).
  // EV-1: a request naming a live master reserves one unit of every pre-auth budget above plus this per-(client,
  // master) budget before its signature is recovered; a success gives the units back, so only failures spend them.
  // Once any of them is spent the recovery waits in the slow lane: one recovery per slowLaneIntervalMs at most, at
  // most slowLaneMax waiting in all and slowLanePerSource per (IPv6 /48 or IPv4 address, master), sources served in turn (R1: every
  // request counts against the caps, the brake too, since its body is unsigned until recovery). A full share drops
  // that source's oldest waiter, so a source's newest request always gets a place; a full lane displaces a waiter
  // only from a queue longer than the newcomer's own source's.
  recoverFailsPerIpMasterPerMin: number;
  // EV-1s (todo 28): isolation. A correct-MAC request for a keyed master consults ONE budget before its recovery: this
  // per-master one (reserved, given back on success). No per-client, per-/48 or global budget is read for it.
  //   Who can spend it: only holders of that master's request key (the MAC is checked first).
  //   Whose requests it can delay: only that master's own; past it they wait in that master's own queue.
  //   An owner's own burst of more than this many requests in flight at once queues the excess the same way.
  recoverFailsPerKeyedMasterPerMin: number;
  // EV-5 (todo 30): a window on ALL fast recoveries for one slot holder, success or failure. Past it the request
  // waits in that master's own queue (the keyed ring) and is never refused for it.
  //   Who can spend it: only holders of that master's request key (the MAC is checked first).
  //   What it costs them: nothing beyond the key, and the key is in force only while the master has a live agent.
  //   Whose requests it can delay: only that master's own.
  // The web client polls every 30 s, so an owner uses a few of these a minute.
  // Not covered: a live master WITHOUT a slot. With no MAC a window cannot tell the owner from a stranger, so its
  // valid signatures stay bounded only by the per-master write and GET windows; its brake route is not windowed.
  recoveriesPerKeyedMasterPerMin: number;
  // EV-1t (todo 30): a key SLOT is held only by a master with a live agent: approved by the venue (hl-tradexyz or
  // arcus, where the venue itself accepted the user's signed approval for a funded account) and not expired. A key
  // sent at /agents by a master with no such agent is only staged in memory for pendingTtlMs; it holds no slot and gets
  // the unkeyed rules. Slots have no age, so re-sending a key changes nothing.
  //   Who can spend a slot: only a master with a live agent. What it costs: a funded venue account whose venue
  //   accepted the approval, for as long as the slot is held. Whose requests it can delay: nobody's; a master without
  //   a slot keeps the unkeyed rules, its calls still succeed, and /agents and /status say `requestKey: "not-armed"`.
  //   What frees a slot: only its own master losing its live agent (revoked, closed, expired). Nothing a stranger does.
  //   When every slot is held by a live agent, later live masters wait in arrival order and one alert line is logged
  //   for each; the first freed slot goes to the first of them.
  // Worst minute, restated: an attacker needs keyedMastersMax funded venue accounts with approved agents to hold
  // every slot, and then spends, per minute on the fast path,
  //   failures:   1,536 x recoverFailsPerKeyedMasterPerMin 8  x 0.44 ms =  5.41 s =  9.0% of one core (keyedBudgetWorstCase)
  //   everything: 1,536 x recoveriesPerKeyedMasterPerMin 30    x 0.44 ms = 20.28 s = 33.8% of one core (keyedWindowWorstCase)
  // The second line includes the first. No honest keyed owner is delayed by it: each still has its own window, its own
  // failure budget and its own queue. A stranger without funded accounts holds no slot and adds nothing to either line.
  keyedMastersMax: number;
  slowLaneIntervalMs: number;
  slowLaneMax: number;
  slowLanePerSource: number;
}

export const DEFAULT_LIMITS: ApiLimits = {
  bodyMaxBytes: 8 * 1024,
  perIpPerMin: 120,
  perMasterPerMin: 60,
  agentsPerMasterPerHour: 12,
  agentsPerIpPerHour: 60,
  newMastersPerIpPerDay: 10,
  newMastersPerHour: 500,
  relaysPerMin: 30,
  pendingTtlMs: 10 * 60_000,
  brakeLiftsPerMasterPerMin: 30,
  tgLinksPerMasterPerHour: 10,
  preAuthPerIpPerMin: 600,
  preAuthPerNet48PerMin: 2_400,
  preAuthGlobalPerMin: 6_000,
  getsPerMasterPerMin: 600,
  recoverFailsPerIpMasterPerMin: 120,
  recoverFailsPerKeyedMasterPerMin: 8,
  recoveriesPerKeyedMasterPerMin: 30,
  keyedMastersMax: 1_536,
  slowLaneIntervalMs: 5, //  at most 200 slow recoveries a second, under 10% of one core at 0.44 ms each
  slowLaneMax: 4_096,
  slowLanePerSource: 4,
};

/** Measured cost of one EIP-191 recovery on the enclave's core, in ms (the figure every bound here is written in). */
export const RECOVER_MS = 0.44;
/** EV-1s: the most fast keyed failures in one minute (every slot holder spending its whole own failure budget), and the
 *  share of one core that costs. The slow lane (one per slowLaneIntervalMs, 8.8%) and the unkeyed pre-auth tiers
 *  (preAuthGlobalPerMin, 4.4%) are separate, older bounds and add to it. */
export function keyedBudgetWorstCase(l: ApiLimits): { recoveriesPerMin: number; coreShare: number } {
  const recoveriesPerMin = l.keyedMastersMax * l.recoverFailsPerKeyedMasterPerMin;
  return { recoveriesPerMin, coreShare: (recoveriesPerMin * RECOVER_MS) / 60_000 };
}

/** EV-5 (todo 30): the most fast recoveries of any kind in one minute when every slot is held and every holder sends
 *  its whole window, and the share of one core that costs. Holding every slot takes keyedMastersMax live agents. */
export function keyedWindowWorstCase(l: ApiLimits): { recoveriesPerMin: number; coreShare: number } {
  const recoveriesPerMin = l.keyedMastersMax * l.recoveriesPerKeyedMasterPerMin;
  return { recoveriesPerMin, coreShare: (recoveriesPerMin * RECOVER_MS) / 60_000 };
}

/** The vault sweeps a pending request this long after pendingTtlMs, so an approval being posted is never cut off. */
export const PENDING_SWEEP_GRACE_MS = 10 * 60_000;
/** An approved agent is forgotten this long after it expired, and only when the runner holds nothing for its master. */
export const AGENT_FORGET_GRACE_MS = 7 * 86_400_000;

// Todo 32 (IND7-1): enclave state a caller can create, worst case, restated.
//
// Vault records (vault.ts). No write is O(total state): a change seals one master's blob (a few hundred bytes) and,
// for an approval, the last used shard (at most 1,024 entries, ~45 KB). A request never waits on more than that.
//   Pending requests. Who: anyone with a wallet, free. Rate: every request naming a master with no live agent draws
//     on preAuthGlobalPerMin (6,000 a minute across every client, never given back) before it reaches /agents, and
//     new masters are also held to newMastersPerHour (500). Expires: pendingTtlMs + PENDING_SWEEP_GRACE_MS (20 min)
//     after it was made, re-sent or not (a re-send is a new request with a new key); the sweep runs on every /agents
//     and once a minute and deletes the sealed key and the record. Most alive at once: 21 one-minute windows can
//     meet inside 20 minutes, so 126,000 records and keys (~40 MB sealed, ~60 MB of memory), and only while the
//     attacker spends the whole global pre-auth budget every minute and has first built up that many masters at 500
//     an hour. Twenty minutes after it stops, or at the next start, none is left.
//   Known masters with no record (so the new-master limits count a master once a day, not once per request). Who:
//     the same. Rate: newMastersPerHour (500). Expires: MASTER_FORGET_GRACE_MS (24 h) after the master was FIRST seen;
//     asking again does not extend it. Most alive at once: 12,000 blobs of ~30 bytes.
//   Renewal requests of masters WITH an approved agent: at most one per (master, venue), the same expiry. Who: only
//     owners of funded, venue-approved accounts.
//   Approved agents and the permanent used set: one record per (master, venue) and about two used entries per
//     approval (~45 bytes sealed, ~100 bytes of memory each). Who: only a master whose approval the venue accepted
//     (a funded account), at most agentsPerMasterPerHour (12) an hour each and relaysPerMin (30) a minute across all
//     first approvals. Expires: the record AGENT_FORGET_GRACE_MS after the agent expired when the runner holds
//     nothing for the master; used entries never (they are what refuses a replayable address). At 1,000,000 approvals
//     that is ~90 MB sealed in ~2,000 shards, read once at start, and still one ~45 KB write per approval.
//   A never-approved address is NOT kept after its request expires: its key never signed and is deleted (vault.ts).
//
// Rate windows (Windows below). Keys are grouped by the part before the first "|"; a key with no "|" is a global
// counter (pa-all, new-all, relay).
//   Global counters: a fixed handful, in their own table, never pruned, never evicted, never refused.
//   Every other class: its own table of at most MAX_KEYS (200,000) windows, ~100 bytes each. Prune removes EXPIRED
//     windows only, from the front, a bounded number a call (todo 33). A class still full of live windows refuses NEW keys (take() is false, full() is true: the caller
//     answers 429 or queues, as for a spent limit) until the earliest of its windows expires; live limits are never
//     forgotten, and one class filling up changes nothing in any other.
//   Who can fill a class: only pa-ip and pa-48 are free (one key per IPv6 /64 or /48 before any check; 60 s windows),
//     so 200,001 distinct /64s inside a minute make the 200,001st and later NEW /64s wait out the minute (429 for an
//     unknown master, the slow lane for a live one). Every other class is minted behind a global counter or by a
//     master with an approved agent, and stays under MAX_KEYS: pf and ip at most preAuthGlobalPerMin (6,000) new keys
//     a minute with 60 s windows; agents-m one per master the vault knows (unapproved: 12,000 remembered plus
//     126,000 with a live request at most, see above); new-ip at most newMastersPerHour an hour (12,000 live over
//     its day); m / mg / kr / kf / brake-lift / tg-link / link one per approved master or link (past 200,000
//     approved masters active inside one window, raise MAX_KEYS: a full class would limit the newest).
//     agents-ip is the one bounded class that can still fill: its keys are minted at most preAuthGlobalPerMin a
//     minute but last an hour, so 34 minutes of the WHOLE global pre-auth budget, spent on signed /agents calls of
//     17,000 or more unapproved masters from as many /64s, fill it. Then an unapproved master's /agents from an
//     address with no window yet answers 429 until the oldest window ends. That attacker is already turning every
//     unapproved caller away by spending the global budget; a master with an approved agent never reads agents-ip.
//   Worst memory: 3 x 200,000 keys (~60 MB) plus the bounded classes above (~20 MB).
//
// Complexity audit (todo 33, IND8-1). Every loop, spread, sort, JSON.stringify and Map/Set walk a request handler can
// reach in api.ts, vault.ts, limits.ts, sealer.ts and runner.ts, with its worst size and who controls that size.
// The rule: whatever a stranger (a free wallet) can grow, a request walks in O(1) or O(a fixed max). "Funded" below
// means a master whose approval hl-tradexyz or arcus accepted (the shipped ENCLAVE_VENUES); see the last line.
// When you add a loop to one of these files, add its line here.
//
//  Stranger-grown state. Each is O(1) or O(PRUNE_BATCH = 64) per request.
//   api   seen (signatures)        up to ~3 min of signed traffic: 6,000/min unapproved + the slow lane 12,000/min
//                                  -> front prune, at most 64 a request, stops at the first live entry [was a walk
//                                     of all of it once a second]
//   api   pending (approvals)      one per (master, venue) asked in the last 10 min, <= 60,000 -> front prune, 64 a
//                                  request [was a walk of all of it on every /agents]
//   api   staged (request keys)    the same size -> front prune, 64 a request [had no cap on one call's work]
//   api   lanes / byLen (slow lane) <= slowLaneMax 4,096 waiters -> O(slowLanePerSource 4): heads only
//   api   body read                <= bodyMaxBytes 8 KB + one chunk; JSON.parse of the same. Nothing from a body is
//                                  stored unchecked: arcus accountIndex is an integer 0-9 before any record [IND9-1]
//   lim   Windows class tables     <= MAX_KEYS 200,000 each; pa-ip and pa-48 are free to fill -> lookup O(1); a full
//                                  class drops expired windows from its front, 64 a call [was a walk of all 200,000,
//                                  up to once a millisecond with staggered windows]
//   lim   ipBucket / net48 / clientIp   one address, one X-Forwarded-For header (bounded by the server's header cap)
//   api   region gate, cors        operator-set range and origin lists; the DB-IP lookup is a binary search
//   vault retired (replaced addrs) one per replaced request, kept up to ~40 min (its own TTL after
//                                  replacement), <= preAuthGlobalPerMin 6,000 a minute x 40 = 240,000 -> sweep drops <= max
//                                  (32) a call, each O(1) [IND8-1: was all of them, each with a walk of pending]
//   vault pending                  <= 126,000 records of a few hundred bytes each (every field checked before it is
//                                  stored [IND9-1]) -> sweep reads the front only, <= max (32) a call
//   vault seen (known masters)     <= 12,000 -> the same
//   vault carried / soft / perm    Set and Map lookups only
//   vault writeMaster, records, knows, hasActive, liveUntil    O(venues = 3)
//   seal  seal / unseal / remove / has   one small blob; list() (a directory read) is called at start only
//
//  State only funded masters, the bot or the operator grow. O(that state) per request; each is bounded as written.
//   api   key slots (sweep, settle, sealSlots JSON)   <= keyedMastersMax 1,536 entries + the funded masters waiting
//                                  in line; walked only after a vault change or the earliest expiry, ~100 KB sealed
//   api   ring (keyed queues)      <= 1,536 masters x slowLanePerSource; heads only
//   api   codes (tg-link)          <= MAX_LIVE_LINK_CODES 100,000, 10 an hour per funded master -> front prune, 64
//   api   links (saveLinks JSON)   one per redeemed code, never expires; re-sealed whole on redeem and delete (bot
//                                  token only). ~80 bytes a link: 8 MB at 100,000 links. Split it before that.
//   api   kill list (JSON)         operator token only
//   api   status / link status     one master's positions and keys
//   vault addUsed                  the last used shard, <= USED_SHARD 1,024 entries (~45 KB) per approval
//   run   persist()                JSON of EVERY master's runner state, on /agents/active, /mandate and a brake
//                                  change: O(funded masters). An estimate: 0.5 KB a master, ~5 MB at 10,000.
//                                  Not split per master yet; do it before 10,000 funded masters.
//
//  Timers and start-up (never inside a request). Timer work is batched and gives the event loop back.
//   vault drain (every minute)     the whole expired backlog, 64 a batch, a pause between batches
//   vault forgetExpired (hourly)   reads every approved record, a pause every 1,024 and after each one forgotten;
//                                  leaves a record that changed after it was read
//   run   tick                     every funded master, awaiting venue I/O for each
//   vault open (start)             reads every used shard and every master blob, sorts pending. Measured: 24,000
//                                  masters with a request open in ~0.1 s in memory; on disk add one small file read
//                                  each. Worst after an attack: 138,000 blobs, most deleted during that same open.
//
//  Known gap, not closed here: rhc-spot. Its activation is posted nowhere, so where rhc-spot is listed in
//  ENCLAVE_VENUES a stranger's /agents + /agents/active counts as an approved agent at no cost: it adds two permanent
//  used entries and one runner state, which turns the "funded" lines above (persist(), the used set) into
//  stranger-grown ones at up to newMastersPerHour. The shipped venue list is hl-tradexyz,arcus. Do not enable
//  rhc-spot on a public enclave until its activation checks the on-chain policy.
const MAX_KEYS = 200_000;

interface Win { n: number; resetAt: number }
/** Insertion order is the order the windows were opened (a renewed window moves to the back). */
interface WinClass { m: Map<string, Win> }
/** Todo 33: the most expired windows one call removes from a full class. A call adds at most one window, so this
 *  keeps up with any rate of new keys while no request ever walks the table. */
export const PRUNE_BATCH = 64;

export class Windows {
  private global = new Map<string, Win>();
  private classes = new Map<string, WinClass>();
  /** NEW keys turned away because their class was full of live windows (each was answered as limited). */
  refusedNew = 0;
  constructor(private maxKeys = MAX_KEYS) {}
  private classOf(key: string, create: boolean): WinClass | undefined {
    const i = key.indexOf("|");
    if (i < 0) return undefined;
    const name = key.slice(0, i);
    let c = this.classes.get(name);
    if (!c && create) { c = { m: new Map() }; this.classes.set(name, c); }
    return c;
  }
  /** True when the class can hold one more key. Todo 33: never a scan. A full class drops EXPIRED windows from its
   *  front only, at most PRUNE_BATCH a call, and stops at the first live one. Every class is used with one window
   *  length, so its front is its earliest expiry; were a class ever mixed, a live window at the front would only
   *  delay the pruning behind it (new keys refused a little longer), never drop a live limit. */
  private room(c: WinClass, now: number): boolean {
    if (c.m.size < this.maxKeys) return true;
    let n = 0;
    for (const [k, w] of c.m) {
      if (n++ >= PRUNE_BATCH || w.resetAt > now) break;
      c.m.delete(k);
    }
    return c.m.size < this.maxKeys;
  }
  /** Counts one hit; false (and not counted) when `key` already used `max` in its window, or when it is a new key
   *  of a class that is full of live windows. */
  take(key: string, max: number, windowMs: number, now: number): boolean {
    const c = this.classOf(key, true), m = c ? c.m : this.global;
    let w = m.get(key);
    if (!w || w.resetAt <= now) {
      if (!w && c && !this.room(c, now)) { this.refusedNew++; return false; }
      if (w && c) c.m.delete(key); // a renewed window goes to the back, so the front stays the earliest expiry
      w = { n: 0, resetAt: now + windowMs };
      m.set(key, w);
    }
    if (w.n >= max) return false;
    w.n++;
    return true;
  }
  /** Gives back one hit taken in the current window (EV-1: a reservation that turned out to be a success). */
  give(key: string, now: number): void {
    const w = (this.classOf(key, false)?.m ?? this.global).get(key);
    if (w && w.resetAt > now && w.n > 0) w.n--;
  }
  /** Peek without counting. A key that could not be given a window now (its class is full) reads as full. */
  full(key: string, max: number, now: number): boolean {
    const c = this.classOf(key, false);
    if (key.indexOf("|") < 0) { const g = this.global.get(key); return !!g && g.resetAt > now && g.n >= max; }
    if (!c) return false;
    const w = c.m.get(key);
    if (w) return w.resetAt > now && w.n >= max;
    return !this.room(c, now);
  }
  get size(): number { let n = this.global.size; for (const c of this.classes.values()) n += c.m.size; return n; }
}

/** An IPv6 address reduced to its /64; IPv4 (and v4-mapped) unchanged. */
export function ipBucket(ip: string): string {
  const a = ip.trim().toLowerCase().replace(/^::ffff:(?=\d+\.)/, "");
  if (!a.includes(":")) return a;
  const [head, tail = ""] = a.split("::");
  const h = head ? head.split(":") : [], t = tail ? tail.split(":") : [];
  const full = a.includes("::") ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  return `${full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** The /48 of an IPv6 bucket (the tier above a /64); an IPv4 address is its own tier. */
export function net48(bucket: string): string {
  if (!bucket.endsWith("::/64")) return bucket;
  return `${bucket.slice(0, -5).split(":").slice(0, 3).join(":")}::/48`;
}

/** The transport peer, or, only when the peer itself is a trusted proxy (the gateway's own address), the right-most
 *  X-Forwarded-For hop it did not vouch for. Left-most hops are whatever the client sent and are never read. */
export function clientIp(req: Request, peer: string | undefined, trustedProxies: string[]): string {
  if (!peer) return "unknown";
  if (!inRange(peer, trustedProxies)) return ipBucket(peer);
  const hops = (req.headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i--) if (!inRange(hops[i], trustedProxies)) return ipBucket(hops[i]);
  return ipBucket(peer);
}
