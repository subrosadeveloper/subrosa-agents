// Transport limits (429, 413, 405, batch), the trusted-proxy caller address, Origin rules, and the landing page.
import { describe, expect, test } from "bun:test";
import { loadConfig } from "../../src/mcp/config";
import { createHandler, MAX_BATCH } from "../../src/mcp/http";
import { callerAddress, callerKey, RateLimiter } from "../../src/mcp/limits";
import { makeTools } from "../../src/mcp/tools";

const cfg = loadConfig({ MCP_PUBLIC: "1", MCP_DEPLOYED_SHA: "abcdef1", MCP_RPC_URL: "http://127.0.0.1:1" });
const tools = makeTools({ cfg });
const mk = (limiter = new RateLimiter(60)) => createHandler({ cfg, tools, limiter });
const post = (h: ReturnType<typeof mk>, body: unknown, headers: Record<string, string> = {}, remote = "203.0.113.5") =>
  h(new Request("http://127.0.0.1:3102/mcp", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }), remote);
const get = (h: ReturnType<typeof mk>, path: string, accept: string) => h(new Request(`http://127.0.0.1:3102${path}`, { headers: { accept } }), "203.0.113.5");
const list = (id = 1) => ({ jsonrpc: "2.0", id, method: "tools/list" });

describe("JSON-RPC", () => {
  test("initialize, tools/list, ping; no session header", async () => {
    const h = mk();
    const r = await post(h, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
    expect(r.status).toBe(200);
    expect(r.headers.get("mcp-session-id")).toBeNull();
    expect((await r.json() as any).result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "subrosa-mcp" } });
    const names = ((await (await post(h, list())).json()) as any).result.tools.map((t: any) => t.name);
    expect(names).toEqual(["sbr_version", "sbr_chain", "sbr_vault", "sbr_receipts", "sbr_status", "sbr_prepare_open_vault", "sbr_prepare_set_policy", "sbr_prepare_revoke_agent", "sbr_prepare_withdraw", "sbr_prepare_set_venue_account", "sbr_prepare_fund_venue"]);
    expect(((await (await post(h, { jsonrpc: "2.0", id: 2, method: "ping" })).json()) as any).result).toEqual({});
  });
  test("notifications get 202, unknown methods -32601, bad JSON 400, wrong content type 415", async () => {
    const h = mk();
    expect((await post(h, { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    expect(((await (await post(h, { jsonrpc: "2.0", id: 3, method: "resources/list" })).json()) as any).error.code).toBe(-32601);
    expect((await post(h, "{nope")).status).toBe(400);
    expect((await post(h, list(), { "content-type": "text/plain" })).status).toBe(415);
  });
  test("no tool sends anything: every tool is a read or a prepare", () => {
    for (const t of tools) expect(t.name).toMatch(/^sbr_(version|chain|vault|receipts|status|prepare_[a-z_]+)$/);
  });
});

describe("limits", () => {
  test("batch of 20 answers, 21 is refused, empty batch refused", async () => {
    const h = mk(new RateLimiter(1000));
    const ok = await post(h, Array.from({ length: MAX_BATCH }, (_, i) => list(i + 1)));
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as any[]).length).toBe(20);
    expect((await post(h, Array.from({ length: MAX_BATCH + 1 }, (_, i) => list(i + 1)))).status).toBe(400);
    expect((await post(h, [])).status).toBe(400);
  });
  test("a body over 64 KB: 413 (with and without a content-length)", async () => {
    const h = mk();
    const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: { pad: "x".repeat(70_000) } });
    expect((await post(h, big)).status).toBe(413);
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(big)); c.close(); } });
    expect((await h(new Request("http://127.0.0.1:3102/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: stream, duplex: "half" } as any), "203.0.113.5")).status).toBe(413);
  });
  test("60 calls a minute per caller, then 429 with Retry-After; a batch counts each call", async () => {
    let t = 1_000_000;
    const h = mk(new RateLimiter(60, () => t));
    expect((await post(h, Array.from({ length: 20 }, (_, i) => list(i)))).status).toBe(200);
    for (let i = 0; i < 40; i++) expect((await post(h, list())).status).toBe(200);
    const r = await post(h, list());
    expect(r.status).toBe(429);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await post(h, list(), {}, "203.0.113.6")).status).toBe(200); // another caller
    t += 60_000;
    expect((await post(h, list())).status).toBe(200);
  });
  test("IPv6 callers share a /64", async () => {
    const h = mk(new RateLimiter(2));
    expect((await post(h, list(), {}, "2001:db8:1:2::1")).status).toBe(200);
    expect((await post(h, list(), {}, "2001:db8:1:2:ffff::9")).status).toBe(200);
    expect((await post(h, list(), {}, "2001:db8:1:2:aaaa:bbbb:cccc:dddd")).status).toBe(429);
    expect((await post(h, list(), {}, "2001:db8:1:3::1")).status).toBe(200);
    expect(callerKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
  });
  test("X-Forwarded-For is trusted from loopback (the proxy) only", async () => {
    expect(callerAddress("127.0.0.1", "198.51.100.7", ["127.0.0.1", "::1"])).toBe("198.51.100.7");
    expect(callerAddress("::ffff:127.0.0.1", "198.51.100.7", ["127.0.0.1"])).toBe("198.51.100.7");
    expect(callerAddress("203.0.113.5", "198.51.100.7", ["127.0.0.1"])).toBe("203.0.113.5");
    expect(callerAddress("127.0.0.1", "1.1.1.1, 198.51.100.7", ["127.0.0.1"])).toBe("198.51.100.7");
    const h = mk(new RateLimiter(1));
    // a direct caller cannot dodge the limit by sending a fresh X-Forwarded-For each time
    expect((await post(h, list(), { "x-forwarded-for": "10.0.0.1" })).status).toBe(200);
    expect((await post(h, list(), { "x-forwarded-for": "10.0.0.2" })).status).toBe(429);
    // behind the proxy, each real caller has its own budget
    expect((await post(h, list(), { "x-forwarded-for": "10.0.0.3" }, "127.0.0.1")).status).toBe(200);
    expect((await post(h, list(), { "x-forwarded-for": "10.0.0.4" }, "127.0.0.1")).status).toBe(200);
  });
  test("GET /mcp for an event stream: 405; DELETE (no sessions): 405; PUT on /: 405", async () => {
    const h = mk();
    const r = await get(h, "/mcp", "text/event-stream");
    expect(r.status).toBe(405);
    expect(r.headers.get("allow")).toBe("POST");
    expect((await h(new Request("http://127.0.0.1:3102/mcp", { method: "DELETE" }), "203.0.113.5")).status).toBe(405);
    expect((await h(new Request("http://127.0.0.1:3102/", { method: "PUT" }), "203.0.113.5")).status).toBe(405);
    expect((await get(h, "/nope", "*/*")).status).toBe(404);
  });
});

describe("Origin rules (public keyless mode: any origin, CORS open, no credentials)", () => {
  test("a foreign browser Origin is served like any client, without credentials", async () => {
    const h = mk();
    const r = await post(h, list(), { origin: "https://example.com" });
    expect(r.status).toBe(200);
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(r.headers.get("access-control-allow-credentials")).toBeNull();
    const pre = await h(new Request("http://127.0.0.1:3102/mcp", { method: "OPTIONS", headers: { origin: "https://example.com", "access-control-request-method": "POST" } }), "203.0.113.5");
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-methods")).toContain("POST");
    expect((await post(h, list(), { origin: "null" })).status).toBe(200);
  });
});

describe("landing page", () => {
  const BANNED = /\b(anonymous|invisible|unhackable|live|mainnet|audited|guarantee[sd]?|profit|yield|apy|earn|first)\b/i;
  test("GET / and GET /mcp from a browser: HTML, CSP default-src 'none', noindex, no script", async () => {
    const h = mk();
    for (const path of ["/", "/mcp"]) {
      const r = await get(h, path, "text/html,application/xhtml+xml");
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toContain("text/html");
      expect(r.headers.get("content-security-policy")).toStartWith("default-src 'none'");
      expect(r.headers.get("content-security-policy")).not.toContain("unsafe");
      expect(r.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      const html = await r.text();
      expect(html).not.toMatch(/<script|<style|\sstyle=|\son[a-z]+=/i);
      expect(html).toContain("This address is for AI agents");
      expect(html).toContain("https://mcp.subrosa-agents.com/mcp");
      expect(html).toContain("claude mcp add --transport http subrosa https://mcp.subrosa-agents.com/mcp");
      expect(html).toContain("[mcp_servers.subrosa]");
      expect(html).toContain("short for Subrosa");
      for (const t of tools) expect(html).toContain(t.name);
      expect(html.replace(/<[^>]+>/g, " ")).not.toMatch(BANNED);
    }
  });
  test("GET / with Accept: application/json answers the same as JSON", async () => {
    const r = await get(mk(), "/", "application/json");
    const j: any = await r.json();
    expect(j).toMatchObject({ forAgents: true, endpoint: "https://mcp.subrosa-agents.com/mcp", chainId: 99901 });
    expect(j.tools.map((t: any) => t.name)).toEqual(tools.map((t) => t.name));
    expect(Object.keys(j.setup)).toEqual(["claudeCode", "codex", "cursor", "json"]);
    expect(JSON.stringify(j)).not.toMatch(BANNED);
  });
  test("the Host header is never reflected", async () => {
    const r = await mk()(new Request("http://evil.example/", { headers: { accept: "text/html", host: "evil.example" } }), "203.0.113.5");
    expect(await r.text()).not.toContain("evil.example");
  });
});
