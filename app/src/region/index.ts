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
  /** D84: when set, the proxy headers (country, X-Forwarded-For) are read only if this passes (the edge secret
   *  header the box Caddy adds, src/edge.ts); otherwise the country is unknown = closed to new risk. */
  edge?: (req: Request) => boolean;
}

// IP helpers live in ../net (IPv4 and IPv6 ranges, 119ef4f); one copy for every caller.
export { ipv4ToInt, inRange } from "../net";
import { inRange } from "../net";

export function countryFrom(req: Request, mode: Mode, opts: CountryOpts = {}): string | undefined {
  try {
    if (mode === "header") {
      if (!inRange(opts.peerIp, opts.trustedProxies)) return undefined; // header not from our proxy
      if (opts.edge && !opts.edge(req)) return undefined; // D84: reached the port without the box Caddy
      const v = req.headers.get(opts.header ?? "cf-ipcountry")?.trim();
      return v ? v : undefined;
    }
    if (!opts.peerIp || !opts.lookup) return undefined;
    // Proxies append to X-Forwarded-For, so only the right end is trustworthy: the left-most entries are whatever the
    // client sent. Walk from the right past our own proxies and use the first address they did not vouch for.
    let client: string | undefined = opts.peerIp;
    if (inRange(opts.peerIp, opts.trustedProxies)) {
      if (opts.edge && !opts.edge(req)) return undefined; // D84: X-Forwarded-For not vouched for by the box Caddy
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
  /** D84: the edge secret check (src/edge.ts); unset = proxy address alone (dev and fork only, mainnet refuses). */
  edge?: (req: Request) => boolean;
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
