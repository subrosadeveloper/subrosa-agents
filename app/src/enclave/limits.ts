// Bounds of the enclave's admission area. There are two classes of caller and each has its own, disjoint limits:
//
//   Newcomer (the master has no seat; every stranger is here): POST /agents and POST /agents/active only.
//     newcomer bucket   global, in units: /agents 2, /agents/active 3; taken before anything else, never given back
//     relay bucket      global, one token per approval posted to a venue
//     seat capacity     N_MAX (seats.ts, an operator setting), checked before anything is posted
//   Owner (the master has a seat): every /v1/masters/:master route, authenticated by the request MAC alone.
//     fields of its own seat only: a request bucket, a write bucket, two renewal buckets, a tg-link bucket and the
//     replay ring. Engaging the brake is never counted. An owner's request reads no counter anyone else can write.
//
// No bound here is keyed by an IP address: addresses are free. The IP helpers below serve the region gate only.
//
// State (what exists, who can grow it, what a request walks). N = seats, N <= N_MAX (10,000 by default).
//   seat/<master>      sealed + heap. <= 1,024 bytes sealed, AEAD overhead included (records.ts throws above it); N
//                      records. Grown only by a master whose approval a venue accepted, and only its own. A change
//                      seals this one record. Measured: 426 bytes each, 4.06 MB at 10,000 (bound 10 MB).
//   seat limits, ring  heap, fields of the seat. Five buckets and the replay ring: 64 (ts, tag) pairs in one
//                      768-byte array, at most 64 compares a request, and a floor. Measured: 1,910 bytes of heap a
//                      seat with two agents and a full ring, 18.2 MB at 10,000 (bound 2 KB a seat, 20 MB).
//   runner/<master>    sealed + heap: the core (mandate, brake, limits). <= 4,096 bytes sealed. What an owner's
//                      request changes is this one record. Measured: 482 bytes (bound 40 MB at 10,000).
//   book/<master>      sealed + heap: positions and orders. <= 32,768 bytes sealed. Written by the runner's tick
//                      only, never by a request. Measured: 6,134 bytes for a master trading 7 symbols.
//   newcomer bucket, relay bucket, seat count, two alert timers: numbers.
//   tickets            0 bytes in the enclave; the client carries them (10 min, one HMAC to check).
//   link codes         heap: one live code per seat (10 minutes); a mint seals nothing.
//   Stranger-grown heap and sealed bytes: zero, apart from the request being served (<= bodyMaxBytes).
//   Timer, never inside a request: the reaper, once a minute, at most 256 seats a run from a saved cursor.
//   open() lists and unseals the N seat records. Measured: 269 ms at 10,000 seats on the file sealer (budget 2 s).
//
// Work per request (signature recoveries + key derivations | loop iterations | bytes sealed | venue calls):
//   owner, any route but renewal     0 | ring 64, venues 3, own positions | 0 or one record <= 4 KB | 0
//   owner renewal                    1, then 2 | the same | 0, then <= 1 KB | 0, then 1
//   newcomer /agents                 2 | 0 | 0 | 0
//   newcomer /agents/active          3 | 0 | <= 1 KB + one runner record | 1
//   refused on the owner path (bad MAC, replay, empty bucket, bad ticket)   0 | ring | 0 | 0
//   refused newcomer                 at most what it paid for in units
// Per minute: newcomerUnitsPerMin + N_MAX x renewalsPerDay x 3 / 1,440 (workWorstCase below) = 6,084 = 4.5% of one
// core. Measured: strangers sending valid signatures as fast as the bucket allows caused 6,090 in the minute that
// starts with a full burst (bound 100 + 6,000). An owner's brake and status together took 27.6 ms at worst while
// strangers spent the whole 100-unit burst (budget 100 ms each).
// The measurements are printed by test/enclave/seats.bound.test.ts and seats.test.ts (Apple M-series, bun 1.4).
//
// Complexity audit: every loop a request can reach, its largest size, and who controls that size.
//   | Where (api.ts unless named)             | Loop over                         | Largest      | Controlled by            |
//   | admission: body reader                  | chunks of the body                | 8 KB + 1 chunk | the sender, capped      |
//   | admission: route and venue lookups      | ROUTES (6), allowed venues (3)    | 6            | the code                 |
//   | schema.ts: parseBody                    | keys of the body object           | 8 KB of JSON | the sender, capped; closed key set |
//   | owner check: Seat.once (seats.ts)       | the seat's replay ring            | 64           | the seat's key holder    |
//   | status, link status: keys and expiries  | this master's agents              | 3 venues     | the code                 |
//   | status, link status: positions          | this master's own positions       | venues x listed markets | the owner's mandate; the market list |
//   | tg-link: expired codes from the front   | link codes                        | 4 a request  | the code                 |
//   | mandate: parseMandate (mandate/)        | the mandate's own lists           | 8 KB of JSON | the owner, capped        |
//   | reduce-only, mandate: one seal          | bytes of runner/<master>          | 4,096        | the writer's cap         |
//   | agents/active: one seal                 | bytes of seat/<master>            | 1,024        | the writer's cap         |
//   No request loops over seats, masters, tickets, link codes of other seats or anything a stranger can add to.
//   Outside requests: the reaper (256 seats a run, 32 a batch, then the event loop is given back); the runner's
//   tick (every seat with a mandate, one at a time, on its own timer); open() at start (N records).
//   Two single files still grow with use and are rewritten whole. Neither is reachable from a master's route:
//   links/index (one entry per Telegram link, written by the bot's routes under the bot token) and config/kill
//   (one entry per master the operator braked, written by the operator's route).
import { inRange } from "../net";

export interface ApiLimits {
  bodyMaxBytes: number; //         any /v1/masters body, checked before it is read
  newcomerUnitsPerMin: number; //  global: recoveries and derivations a minute on the newcomer path
  newcomerBurst: number; //        the most the newcomer bucket holds (the longest the event loop is held by strangers)
  relaysPerMin: number; //         global: approvals posted to venues for masters with no seat
  ownerPerMin: number; //          per seat: requests a minute (burst the same); engaging the brake is never counted
  ownerWritesPerMin: number; //    per seat: of those, state changes (mandate, lifting the brake)
  renewalsPerDay: number; //       per seat: /agents calls, and separately /agents/active calls
  tgLinksPerHour: number; //       per seat
}

export const DEFAULT_LIMITS: ApiLimits = {
  bodyMaxBytes: 8 * 1024,
  newcomerUnitsPerMin: 6_000,
  newcomerBurst: 100,
  relaysPerMin: 30,
  ownerPerMin: 20,
  ownerWritesPerMin: 6,
  renewalsPerDay: 4,
  tgLinksPerHour: 10,
};

export const AUTH_WINDOW_MS = 60_000;
/** Units a newcomer's call takes from the newcomer bucket: its recoveries and derivations. */
export const NEWCOMER_UNITS = { agents: 2, active: 3 } as const;
/** One secp256k1 recovery on the enclave's CPU class (measured, todo 23). */
export const RECOVER_MS = 0.44;

/** The most recoveries and derivations a minute, every bucket spent: the newcomer bucket plus every seat's renewals. */
export function workWorstCase(l: ApiLimits, nMax: number): { perMin: number; coreShare: number } {
  const perMin = l.newcomerUnitsPerMin + Math.ceil((nMax * l.renewalsPerDay * 3) / 1_440);
  return { perMin, coreShare: (perMin * RECOVER_MS) / 60_000 };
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

/** The transport peer, or, only when the peer itself is a trusted proxy (the gateway's own address) and (D84) the
 *  request carries the edge secret when one is configured, the right-most X-Forwarded-For hop it did not vouch for. Left-most hops are whatever the client sent and are never read. */
export function clientIp(req: Request, peer: string | undefined, trustedProxies: string[], edge?: (req: Request) => boolean): string {
  if (!peer) return "unknown";
  if (!inRange(peer, trustedProxies)) return ipBucket(peer);
  if (edge && !edge(req)) return ipBucket(peer); // D84: no edge secret = X-Forwarded-For not ours, never read
  const hops = (req.headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i--) if (!inRange(hops[i], trustedProxies)) return ipBucket(hops[i]);
  return ipBucket(peer);
}
