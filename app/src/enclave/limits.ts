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

const MAX_KEYS = 200_000;

export class Windows {
  private m = new Map<string, { n: number; resetAt: number }>();
  /** Counts one hit; false (and not counted) when `key` already used `max` in its window. */
  take(key: string, max: number, windowMs: number, now: number): boolean {
    let w = this.m.get(key);
    if (!w || w.resetAt <= now) {
      if (this.m.size >= MAX_KEYS) this.prune(now);
      w = { n: 0, resetAt: now + windowMs };
      this.m.set(key, w);
    }
    if (w.n >= max) return false;
    w.n++;
    return true;
  }
  /** Gives back one hit taken in the current window (EV-1: a reservation that turned out to be a success). */
  give(key: string, now: number): void {
    const w = this.m.get(key);
    if (w && w.resetAt > now && w.n > 0) w.n--;
  }
  /** Peek without counting. */
  full(key: string, max: number, now: number): boolean {
    const w = this.m.get(key);
    return !!w && w.resetAt > now && w.n >= max;
  }
  private prune(now: number): void {
    for (const [k, w] of this.m) if (w.resetAt <= now) this.m.delete(k);
    // still full of live windows: drop the oldest half rather than grow without bound
    if (this.m.size >= MAX_KEYS) { let i = 0; for (const k of this.m.keys()) { if (i++ > MAX_KEYS / 2) break; this.m.delete(k); } }
  }
  get size(): number { return this.m.size; }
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
