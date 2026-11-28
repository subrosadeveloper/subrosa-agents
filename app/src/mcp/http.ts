// Streamable HTTP transport, JSON responses only, no sessions, no server stream.
//   POST /mcp       JSON-RPC (one message or a batch of up to 20), 64 KB body, 60 tool calls a minute per caller
//                   (IPv4 address or IPv6 /64), 240 a minute per IPv6 /48, 32 tool calls in flight process-wide (BUSY
//                   past that, before any RPC), and a ceiling of 32 upstream RPC requests per tool call (DR2-L1)
//   GET  /mcp       an event stream is refused with 405; a browser asking for HTML gets the landing page
//   GET  /          landing page (HTML, or JSON on Accept: application/json)
// Browser origins, public keyless mode: any Origin is served, CORS open without credentials (nothing here is
// behind a cookie or a key, so a foreign page gains nothing a plain HTTP client would not have).
import { callerAddress, callerKey, callerKey48, InFlight, RateLimiter } from "./limits";
import { landingHtml, landingJson, LANDING_HEADERS } from "./landing";
import { SERVER_NAME, SERVER_VERSION, ToolError, type ToolDef } from "./tools";
import type { McpConfig } from "./config";

export const MAX_BODY = 64 * 1024;
export const MAX_BATCH = 20;
export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, accept, mcp-protocol-version",
  "access-control-max-age": "600",
};

type Msg = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any };

export interface Logger { (line: string): void }

export function createHandler(o: { cfg: McpConfig; tools: ToolDef[]; limiter?: RateLimiter; limiter48?: RateLimiter; inFlight?: InFlight; log?: Logger }) {
  const { cfg, tools } = o;
  const limiter = o.limiter ?? new RateLimiter(cfg.ratePerMinute);
  const limiter48 = o.limiter48 ?? new RateLimiter(cfg.ratePer48Minute);
  const inFlight = o.inFlight ?? new InFlight(cfg.maxInFlight);
  const log = o.log ?? (() => {});
  const byName = new Map(tools.map((t) => [t.name, t]));
  const toolList = tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));

  const reply = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
    new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...CORS, "x-content-type-options": "nosniff", "cache-control": "no-store", ...extra } });
  const rpcError = (id: Msg["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

  const landing = (accept: string) => accept.includes("application/json") && !accept.includes("text/html")
    ? new Response(JSON.stringify(landingJson(cfg.publicUrl, cfg.chainId, tools)), { headers: { "content-type": "application/json", ...CORS, ...LANDING_HEADERS } })
    : new Response(landingHtml(cfg.publicUrl, cfg.chainId, tools), { headers: { "content-type": "text/html; charset=utf-8", ...LANDING_HEADERS } });

  async function readCapped(req: Request): Promise<Uint8Array | null> {
    const len = Number(req.headers.get("content-length") ?? "0");
    if (len > MAX_BODY) return null;
    if (!req.body) return new Uint8Array();
    const reader = req.body.getReader();
    const parts: Uint8Array[] = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.byteLength;
      if (n > MAX_BODY) { await reader.cancel().catch(() => {}); return null; }
      parts.push(value);
    }
    const out = new Uint8Array(n);
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.byteLength; }
    return out;
  }

  async function one(m: Msg): Promise<unknown | null> {
    const isNote = m === null || typeof m !== "object" || !("id" in m) || m.id === undefined;
    if (!m || typeof m !== "object" || m.jsonrpc !== "2.0" || typeof m.method !== "string") return isNote && m && typeof m === "object" && m.jsonrpc === "2.0" ? null : rpcError(m?.id, -32600, "invalid request");
    if (m.id !== undefined && m.id !== null && typeof m.id !== "string" && typeof m.id !== "number") return rpcError(null, -32600, "invalid id");
    if (isNote) return null; // notifications (initialized, cancelled) need no answer
    const ok = (result: unknown) => ({ jsonrpc: "2.0", id: m.id, result });
    switch (m.method) {
      case "initialize": {
        const want = String(m.params?.protocolVersion ?? "");
        return ok({ protocolVersion: PROTOCOL_VERSIONS.includes(want) ? want : PROTOCOL_VERSIONS[0], capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
          instructions: "Subrosa tools (sbr_ = Subrosa, not a ticker). Keyless: prepare tools return unsigned transactions for the vault owner's wallet." });
      }
      case "ping": return ok({});
      case "tools/list": return ok({ tools: toolList });
      case "tools/call": {
        const name = String(m.params?.name ?? "");
        const t = byName.get(name);
        if (!t) return rpcError(m.id, -32602, `unknown tool ${name.slice(0, 64)}`);
        if (!inFlight.tryAcquire()) {
          const err = { error: "BUSY", message: "the server is at its limit of tool calls in flight; retry in a few seconds" };
          return ok({ content: [{ type: "text", text: JSON.stringify(err) }], structuredContent: err, isError: true });
        }
        try {
          const out = await t.run(m.params?.arguments ?? {});
          return ok({ content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out, isError: false });
        } catch (e) {
          const err = e instanceof ToolError ? { error: e.code, message: e.message } : { error: "INTERNAL", message: "the tool failed" };
          if (!(e instanceof ToolError)) log(`tool ${name} failed internally`);
          return ok({ content: [{ type: "text", text: JSON.stringify(err) }], structuredContent: err, isError: true });
        } finally { inFlight.release(); }
      }
      default: return rpcError(m.id, -32601, "method not found");
    }
  }

  return async function handle(req: Request, remote: string | undefined): Promise<Response> {
    const url = new URL(req.url);
    const accept = req.headers.get("accept") ?? "";
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (path === "/") {
      if (req.method === "GET" || req.method === "HEAD") return landing(accept);
      return reply({ error: "method not allowed" }, 405, { allow: "GET" });
    }
    if (path === "/health" && req.method === "GET") return reply({ ok: true });
    if (path !== "/mcp") return reply({ error: "not found" }, 404);
    if (req.method === "GET" || req.method === "HEAD") {
      if (accept.includes("text/event-stream")) return reply(rpcError(null, -32000, "no server stream: POST JSON-RPC to this endpoint"), 405, { allow: "POST" });
      if (accept.includes("text/html") || accept.includes("application/json")) return landing(accept);
      return reply(rpcError(null, -32000, "POST JSON-RPC to this endpoint"), 405, { allow: "POST" });
    }
    if (req.method !== "POST") return reply(rpcError(null, -32000, "method not allowed (no sessions)"), 405, { allow: "POST" });

    const ct = req.headers.get("content-type") ?? "";
    if (!ct.toLowerCase().startsWith("application/json")) return reply(rpcError(null, -32700, "content-type must be application/json"), 415);
    const raw = await readCapped(req);
    if (!raw) return reply(rpcError(null, -32600, `body over ${MAX_BODY} bytes`), 413);
    let body: unknown;
    try { body = JSON.parse(new TextDecoder().decode(raw)); } catch { return reply(rpcError(null, -32700, "parse error"), 400); }
    const batch = Array.isArray(body);
    const msgs = (batch ? body : [body]) as Msg[];
    if (batch && msgs.length === 0) return reply(rpcError(null, -32600, "empty batch"), 400);
    if (msgs.length > MAX_BATCH) return reply(rpcError(null, -32600, `batch over ${MAX_BATCH} messages`), 400);

    const addr = callerAddress(remote, req.headers.get("x-forwarded-for"), cfg.trustedProxies);
    const who = callerKey(addr);
    const net48 = callerKey48(addr);
    const calls = Math.max(1, msgs.filter((m) => m && typeof m === "object" && "id" in m && m.id !== undefined).length);
    // the /48 is checked first and charged only once the /64 accepts, so a refusal never spends either budget
    if (net48 && !limiter48.fits(net48, calls)) return reply(rpcError(null, -32000, `rate limit: ${cfg.ratePer48Minute} calls a minute per IPv6 /48`), 429, { "retry-after": String(limiter48.take(net48, calls).retryAfterSec) });
    const gate = limiter.take(who, calls);
    if (!gate.ok) return reply(rpcError(null, -32000, `rate limit: ${cfg.ratePerMinute} calls a minute`), 429, { "retry-after": String(gate.retryAfterSec) });
    if (net48) limiter48.take(net48, calls);

    const out = (await Promise.all(msgs.map(one))).filter((x) => x !== null);
    if (out.length === 0) return new Response(null, { status: 202, headers: CORS });
    return reply(batch ? out : out[0]);
  };
}
