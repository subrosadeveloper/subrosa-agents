// Region gate: decides who may OPEN new strategies. It never gates exits, revokes or statements.
// Stores nothing, logs nothing about the requester, sets no cookie.
import { Hono } from "hono";
import { cors } from "../cors";
import type { MiddlewareHandler } from "hono";
import { LIST_VERSION, surfaceAllowed } from "../../../sdk/src/geofence";

export type Mode = "header" | "db";
export interface CountryOpts {
  peerIp?: string; // transport peer address (never logged or stored)
  trustedProxies?: string[]; // CIDRs or exact IPs allowed to assert the header (header mode)
  header?: string; // default CF-IPCountry
  lookup?: (ip: string) => string | undefined; // db mode: ip -> ISO2 (in memory)
}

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

export function countryFrom(req: Request, mode: Mode, opts: CountryOpts = {}): string | undefined {
  try {
    if (mode === "header") {
      if (!inRange(opts.peerIp, opts.trustedProxies)) return undefined; // header not from our proxy
      const v = req.headers.get(opts.header ?? "cf-ipcountry")?.trim();
      return v ? v : undefined;
    }
    if (!opts.peerIp || !opts.lookup) return undefined;
    // Proxies append to X-Forwarded-For, so only the right end is trustworthy: the left-most entries are whatever the
    // client sent. Walk from the right past our own proxies and use the first address they did not vouch for.
    let client: string | undefined = opts.peerIp;
    if (inRange(opts.peerIp, opts.trustedProxies)) {
      const hops = (req.headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      client = undefined;
      for (let i = hops.length - 1; i >= 0; i--) {
        if (!inRange(hops[i], opts.trustedProxies)) { client = hops[i]; break; }
      }
      if (!client) return undefined; // a proxy with no client address = unknown = closed
    }
    return opts.lookup(client) || undefined; // a DB miss is unknown
  } catch {
    return undefined; // lookup error = unknown = closed
  }
}

const EXIT_RE = /withdraw|revoke|exit|statement/i;

// Mounted only on new-strategy scopes. Refuses (throws at boot) names that look like exit routes.
export function regionMiddleware(scope: "open" | "agents" | "mandate", cfg: RegionConfig = defaultConfig()): MiddlewareHandler {
  if (EXIT_RE.test(scope)) throw new Error(`region gate must never be mounted on an exit route: ${scope}`);
  return async (c, next) => {
    const allowed = decide(c.req.raw, cfg, peerOf(c));
    if (!allowed) return c.json({ allowed: false, listVersion: LIST_VERSION }, 403);
    await next();
  };
}

export function assertNotExitRoute(path: string): void {
  if (EXIT_RE.test(path)) throw new Error(`region gate must never be mounted on an exit route: ${path}`);
}

export interface RegionConfig {
  /** Exact web origins allowed to read the answer from a browser (todo 29 gap 6). */
  corsOrigins?: readonly string[];
  mode: Mode;
  trustedProxies: string[];
  header?: string;
  lookup?: (ip: string) => string | undefined;
}

export function defaultConfig(): RegionConfig {
  return { mode: "header", trustedProxies: [] };
}

function peerOf(c: any): string | undefined {
  try {
    return c.env?.requestIP?.(c.req.raw)?.address ?? c.env?.ip?.address;
  } catch {
    return undefined;
  }
}

function decide(req: Request, cfg: RegionConfig, peerIp?: string): boolean {
  return surfaceAllowed(countryFrom(req, cfg.mode, { ...cfg, peerIp }));
}

// GET /v1/region: the same body for every closed reason; no country echoed.
export function regionApp(cfg: RegionConfig = defaultConfig()): Hono {
  const app = new Hono();
  app.use("*", cors(cfg.corsOrigins ?? []));
  app.get("/v1/region", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ allowed: decide(c.req.raw, cfg, peerOf(c)), listVersion: LIST_VERSION });
  });
  return app;
}
