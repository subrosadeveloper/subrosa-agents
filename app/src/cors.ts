// CORS for the services the web app calls from its own origin (todo 29 gap 6). An explicit allow-list of exact origins
// from validated config: the matching origin is echoed, never `*`, never credentials (the app sends none). A foreign
// origin gets no Access-Control-Allow-Origin, so a browser on another site cannot read an answer or send the signed,
// MAC'd requests (their custom headers need a preflight that only listed origins pass). Preflights are answered here,
// before any route or auth middleware. Requests with no Origin (server to server, the bot) pass untouched.
import type { MiddlewareHandler } from "hono";

export const CORS_ALLOW_HEADERS = "content-type, x-subrosa-ts, x-subrosa-sig, x-subrosa-mac, x-subrosa-epoch";
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

export class CorsConfigError extends Error {}

/** "https://a.example, http://127.0.0.1:5173" -> exact origins. https only, except plain http on a loopback host. */
export function parseCorsOrigins(raw: string | undefined): string[] {
  const out: string[] = [];
  for (const s of (raw ?? "").split(",").map((x) => x.trim()).filter(Boolean)) {
    let u: URL;
    try { u = new URL(s); } catch { throw new CorsConfigError(`CORS origin "${s}" is not a URL`); }
    if (u.origin === "null" || u.origin !== s.replace(/\/$/, "") || s.endsWith("/")) throw new CorsConfigError(`CORS origin "${s}" must be an exact origin (scheme://host[:port]), no path`);
    if (u.protocol !== "https:" && !(u.protocol === "http:" && LOCAL.has(u.hostname))) throw new CorsConfigError(`CORS origin "${s}" must be https (plain http only on localhost)`);
    if (!out.includes(u.origin)) out.push(u.origin);
  }
  return out;
}

export function cors(origins: readonly string[]): MiddlewareHandler {
  const allowed = new Set(origins);
  return async (c, next) => {
    const origin = c.req.header("origin");
    if (!origin) return next();
    const ok = allowed.has(origin);
    if (c.req.method === "OPTIONS" && c.req.header("access-control-request-method")) {
      if (!ok) return c.body(null, 403, { Vary: "Origin" });
      return c.body(null, 204, {
        "Access-Control-Allow-Origin": origin, Vary: "Origin", "Access-Control-Allow-Methods": "GET, POST",
        "Access-Control-Allow-Headers": CORS_ALLOW_HEADERS, "Access-Control-Max-Age": "600",
      });
    }
    await next();
    c.res.headers.append("Vary", "Origin");
    if (ok) c.res.headers.set("Access-Control-Allow-Origin", origin);
  };
}
