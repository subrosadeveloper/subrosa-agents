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
  // The total is bounded by counting keyed masters, not by a shared recovery gate: at most keyedMastersMax masters
  // hold a request key, so the worst minute of fast keyed failures is
  //   keyedMastersMax x recoverFailsPerKeyedMasterPerMin x 0.44 ms = 1,536 x 8 x 0.44 ms = 5.41 s = 9.0% of one core
  // (keyedBudgetWorstCase below; a test holds the defaults under 10%). A rate limit alone cannot give this: at
  // newMastersPerHour an attacker would pass any fixed count within days, so the count itself is capped.
  //   Who can spend it: anyone able to register masters (bounded by newMastersPerHour and newMastersPerIpPerDay).
  //   Whose requests it can delay: no keyed master's, ever. Past the cap a key is first taken back from a master
  //   with nothing to brake (no active agent, no runner state, key older than pendingTtlMs); if there is none, the
  //   NEWCOMER stays unkeyed and gets the unkeyed behaviour above (its /agents call still succeeds).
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
  keyedMastersMax: 1_536,
  slowLaneIntervalMs: 5, //  at most 200 slow recoveries a second, under 10% of one core at 0.44 ms each
  slowLaneMax: 4_096,
  slowLanePerSource: 4,
};

/** Measured cost of one EIP-191 recovery on the enclave's core, in ms (the figure every bound here is written in). */
export const RECOVER_MS = 0.44;
/** EV-1s: the most fast keyed failures in one minute (every keyed master spending its whole own budget), and the
 *  share of one core that costs. The slow lane (one per slowLaneIntervalMs, 8.8%) and the unkeyed pre-auth tiers
 *  (preAuthGlobalPerMin, 4.4%) are separate, older bounds and add to it. */
export function keyedBudgetWorstCase(l: ApiLimits): { recoveriesPerMin: number; coreShare: number } {
  const recoveriesPerMin = l.keyedMastersMax * l.recoverFailsPerKeyedMasterPerMin;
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
