// Request limits for POST /v1/relay (r1-relayer-01, r1-relayer-03). Two classes with separate buckets: exits
// (withdraw, revoke) get their own, much larger budget, so a flood of opens can never use up an exit's allowance.
// A refused exit is only "the relayer will not pay for this one right now": the same signature can always be sent
// on chain by the owner from any address (app/scripts/exit/README.md), so nothing here gates the exit itself.
// Keys are client network prefixes (IPv4 /32, IPv6 /64) and vault/owner addresses. They are HMAC'd with a random
// per-process key before they are stored, live only in memory, and are never logged.
import { createHmac, randomBytes } from "node:crypto";
import { inRange } from "../region/index";

export interface Rate { perMin: number; burst: number }

export interface Limits {
  exitPerIp: Rate; exitPerVault: Rate; // exits: generous
  exitPer48: Rate; // r2-relayer-03: all /64s of one IPv6 /48 together (a routed /48 is free to get)
  exitUnknown: Rate; // r2-relayer-03: one strict shared bucket for clients whose address is unknown, never a known one's
  openPerIp: Rate; openPerOwner: Rate; // opens and venue-account changes
  exitPendingPerOwner: number; // queued + sent items of one owner, any kind, beyond which a new exit is not relayed
  openPendingPerOwner: number; // queued + sent items of one owner beyond which a new open/bind is refused
  bodyMaxBytes: number;
  gasPerHour: number; gasPerDay: number; // shared relayed-gas pool (gas units): exits past a vault's allowance, and opens (half)
  allowanceGasPerDay: number; // ER-2: global ceiling per UTC day on gas paid from per-vault exit allowances (gas units)
  allowanceMinPermille: number; // R2: an allowance-paid withdraw moves at least this many thousandths of a whole token
  allowanceFreshPct: number; // R2: share (%) of the ceiling that vaults holding no value before today may use together
}

export const DEFAULT_LIMITS: Limits = {
  exitPerIp: { perMin: 60, burst: 60 },
  exitPerVault: { perMin: 20, burst: 20 },
  exitPer48: { perMin: 240, burst: 240 },
  exitUnknown: { perMin: 60, burst: 60 },
  openPerIp: { perMin: 6, burst: 6 },
  openPerOwner: { perMin: 4, burst: 4 },
  exitPendingPerOwner: 8,
  openPendingPerOwner: 3,
  bodyMaxBytes: 8192,
  gasPerHour: 60_000_000, gasPerDay: 600_000_000,
  allowanceGasPerDay: 300_000_000,
  allowanceMinPermille: 100,
  allowanceFreshPct: 50,
};

/** Token buckets keyed by an opaque string. Bounded: idle (full) buckets are dropped first when the map is full. */
export class Buckets {
  private m = new Map<string, { t: number; at: number }>();
  constructor(private rate: Rate, private now: () => number, private maxKeys = 200_000) {}

  take(key: string): boolean {
    const now = this.now();
    const perMs = this.rate.perMin / 60_000;
    let b = this.m.get(key);
    if (b) b.t = Math.min(this.rate.burst, b.t + (now - b.at) * perMs);
    else {
      if (this.m.size >= this.maxKeys) this.evict(now, perMs);
      b = { t: this.rate.burst, at: now };
      this.m.set(key, b);
    }
    b.at = now;
    if (b.t < 1) return false;
    b.t -= 1;
    return true;
  }

  private evict(now: number, perMs: number) {
    for (const [k, b] of this.m) if (b.t + (now - b.at) * perMs >= this.rate.burst) this.m.delete(k);
    if (this.m.size >= this.maxKeys) this.m.delete(this.m.keys().next().value as string); // oldest insert
  }

  get size() { return this.m.size; }
}

/** Network prefix used as the per-client key: an IPv4 address, or the /64 of an IPv6 address. */
export function clientPrefix(ip: string): string {
  const v4 = ip.replace(/^::ffff:/i, "");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v4)) return v4;
  const [head, tail = ""] = ip.toLowerCase().split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const full = ip.includes("::") ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  return full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

/** The IPv6 /48 of an address (r2-relayer-03), or undefined for IPv4. */
export function clientNet48(ip: string): string | undefined {
  const p = clientPrefix(ip);
  if (!p.endsWith("::/64")) return undefined;
  return p.split(":").slice(0, 3).join(":") + "::/48";
}

/** Client address: the TCP peer, or, when the peer is one of our proxies, the right-most X-Forwarded-For hop that
 *  our proxies did not vouch for. Undefined when it cannot be known (a proxy that sent no client address). */
export function clientIp(req: Request, peer: string | undefined, trustedProxies: string[]): string | undefined {
  if (!peer) return undefined;
  if (!inRange(peer, trustedProxies)) return peer;
  const hops = (req.headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i--) if (!inRange(hops[i], trustedProxies)) return hops[i];
  return undefined;
}

const SECRET = randomBytes(32);
export const opaque = (s: string) => createHmac("sha256", SECRET).update(s).digest("base64url").slice(0, 22);
