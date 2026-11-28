// IPv4 and proxy-range helpers for the request budgets (relayer ratelimit.ts, enclave limits.ts). Addresses are read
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

/** True when ip is one of the listed exact addresses or inside one of the listed IPv4 CIDRs. */
export function inRange(ip: string | undefined, ranges: string[] | undefined): boolean {
  if (!ip || !ranges?.length) return false;
  const clean = ip.replace(/^::ffff:/i, "");
  for (const r of ranges) {
    const [base, bitsS] = r.trim().split("/");
    if (bitsS === undefined) {
      if (clean.toLowerCase() === base.toLowerCase()) return true;
      continue;
    }
    const a = ipv4ToInt(clean), b = ipv4ToInt(base), bits = Number(bitsS);
    if (a === undefined || b === undefined || !Number.isInteger(bits) || bits < 0 || bits > 32) continue;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    if (((a & mask) >>> 0) === ((b & mask) >>> 0)) return true;
  }
  return false;
}
