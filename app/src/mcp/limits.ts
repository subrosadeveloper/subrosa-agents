// Per-caller limit and the caller's address. The address comes from X-Forwarded-For only when the socket peer is a
// trusted proxy (loopback = Caddy, which overwrites any client-sent header); otherwise it is the socket address.
// IPv4 callers are keyed by address, IPv6 callers by their /64.

export function callerAddress(remote: string | undefined, forwarded: string | null, trusted: string[]): string {
  const peer = normalise(remote ?? "");
  if (forwarded && trusted.map(normalise).includes(peer)) {
    const last = forwarded.split(",").map((s) => s.trim()).filter(Boolean).pop();
    if (last && /^[0-9a-fA-F:.]+$/.test(last)) return normalise(last);
  }
  return peer || "unknown";
}

function normalise(a: string): string {
  const s = a.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return s.startsWith("::ffff:") && s.includes(".") ? s.slice(7) : s;
}

/** The rate-limit key: the IPv4 address, or the first four groups (/64) of an IPv6 address. */
export function callerKey(addr: string): string {
  if (!addr.includes(":")) return addr;
  const [head, tail = ""] = addr.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = addr.includes("::") ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
  return groups.slice(0, 4).map((g) => (parseInt(g || "0", 16) || 0).toString(16)).join(":") + "::/64";
}

/** Fixed one-minute window per key. take(key, n) consumes n calls or refuses without consuming. */
export class RateLimiter {
  private w = new Map<string, { start: number; used: number }>();
  constructor(private perMinute: number, private now: () => number = Date.now) {}
  take(key: string, n = 1): { ok: boolean; retryAfterSec: number } {
    const t = this.now();
    let e = this.w.get(key);
    if (!e || t - e.start >= 60_000) { e = { start: t, used: 0 }; this.w.set(key, e); }
    if (this.w.size > 50_000) for (const [k, v] of this.w) if (t - v.start >= 60_000) this.w.delete(k);
    const retryAfterSec = Math.max(1, Math.ceil((e.start + 60_000 - t) / 1000));
    if (e.used + n > this.perMinute) return { ok: false, retryAfterSec };
    e.used += n;
    return { ok: true, retryAfterSec };
  }
}
