// IPv4, IPv6 and proxy-range helpers for the request budgets (relayer ratelimit.ts, enclave limits.ts, mcp limits.ts). Addresses are read
// only to pick a rate-limit bucket; nothing here decides who may use the service.

export function ipv4ToInt(ip: string): number | undefined {
  const p = ip.split(".");
  if (p.length !== 4) return undefined;
  let n = 0;
  for (const s of p) {
    if (!/^\d{1,3}$/.test(s) || Number(s) > 255) return undefined;
    n = n * 256 + Number(s);
  }
  return n;
}

/** An IPv6 address as a 128-bit integer (`::` shorthand, an embedded dotted IPv4 tail and a `%zone` are accepted). */
export function ipv6ToBigInt(ip: string): bigint | undefined {
  let s = ip.trim().replace(/^\[|\]$/g, "").replace(/%.*$/, "").toLowerCase();
  if (!s.includes(":") || !/^[0-9a-f:.]+$/.test(s)) return undefined;
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    const n = ipv4ToInt(v4[1]);
    if (n === undefined) return undefined;
    s = s.slice(0, -v4[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return undefined;
  const part = (x: string) => (x ? x.split(":") : []);
  const head = part(halves[0]), tail = halves.length === 2 ? part(halves[1]) : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < (halves.length === 2 ? 1 : 0) || head.length + fill + tail.length !== 8) return undefined;
  let n = 0n;
  for (const g of [...head, ...Array(fill).fill("0"), ...tail]) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return undefined;
    n = (n << 16n) | BigInt(parseInt(g, 16));
  }
  return n;
}

/** The IPv4 address inside an IPv4-mapped IPv6 address (::ffff:a.b.c.d or ::ffff:hhhh:hhhh), else the input. */
function unmap(ip: string): string {
  const n = ip.includes(":") ? ipv6ToBigInt(ip) : undefined;
  if (n !== undefined && n >> 32n === 0xffffn) { const v = Number(n & 0xffffffffn); return `${v >>> 24}.${(v >>> 16) & 255}.${(v >>> 8) & 255}.${v & 255}`; }
  return ip;
}

/** True when ip is one of the listed exact addresses or inside one of the listed IPv4 or IPv6 CIDRs. */
export function inRange(ip: string | undefined, ranges: string[] | undefined): boolean {
  if (!ip || !ranges?.length) return false;
  const clean = unmap(ip.trim());
  const a6 = clean.includes(":") ? ipv6ToBigInt(clean) : undefined;
  for (const r of ranges) {
    const [base, bitsS] = r.trim().split("/");
    if (a6 !== undefined || base.includes(":")) {
      // IPv6: an exact address or a CIDR, compared as numbers so any spelling of the same address matches
      const b6 = ipv6ToBigInt(base), bits = bitsS === undefined ? 128 : Number(bitsS);
      if (a6 === undefined || b6 === undefined || !/^\d{1,3}$/.test(bitsS ?? "128") || bits > 128) continue;
      const shift = BigInt(128 - bits);
      if ((a6 >> shift) === (b6 >> shift)) return true;
      continue;
    }
    if (bitsS === undefined) {
      if (clean.toLowerCase() === base.toLowerCase()) return true;
      continue;
    }
    const a = ipv4ToInt(clean), b = ipv4ToInt(base), bits = Number(bitsS);
    if (a === undefined || b === undefined || !/^\d{1,2}$/.test(bitsS) || bits > 32) continue;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    if (((a & mask) >>> 0) === ((b & mask) >>> 0)) return true;
  }
  return false;
}
