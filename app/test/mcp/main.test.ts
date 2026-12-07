// The process entry: refuses to start with a key (naming the variable, never printing the value), and in public
// mode listens on 127.0.0.1, says "public keyless mode", and answers over real HTTP. Ports 48450-48499.
import { describe, expect, test } from "bun:test";
import { portIn } from "./helpers";

const MAIN = new URL("../../src/bin/mcp.ts", import.meta.url).pathname;
const clean = (extra: Record<string, string>) => ({ PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp", MCP_DEPLOYED_SHA: "abcdef1", ...extra });

describe("mcp main", () => {
  test("refuses to start with a throwaway key; the key never appears in stdout or stderr", async () => {
    const key = "0x" + Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
    const p = Bun.spawn([process.execPath, MAIN], { env: clean({ MCP_PUBLIC: "1", MCP_HTTP_PORT: String(await portIn(48450, 48499)), AGENT_PRIVATE_KEY: key }), stdout: "pipe", stderr: "pipe" });
    const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
    expect(code).toBe(78);
    expect(err).toContain("refusing to start: AGENT_PRIVATE_KEY");
    expect(out + err).not.toContain(key);
    expect(out + err).not.toContain(key.slice(2, 20));
  });

  test("refuses to start without MCP_PUBLIC=1", async () => {
    const p = Bun.spawn([process.execPath, MAIN], { env: clean({}), stdout: "pipe", stderr: "pipe" });
    expect(await p.exited).toBe(78);
    expect(await new Response(p.stderr).text()).toContain("MCP_PUBLIC");
  });

  test("public keyless mode over real HTTP", async () => {
    const port = await portIn(48450, 48499);
    const p = Bun.spawn([process.execPath, MAIN], { env: clean({ MCP_PUBLIC: "1", MCP_HTTP_PORT: String(port), MCP_RPC_URL: "http://127.0.0.1:1" }), stdout: "pipe", stderr: "pipe" });
    try {
      const reader = p.stderr.getReader();
      let log = "";
      for (let i = 0; i < 100 && !log.includes("listening"); i++) { const { value, done } = await reader.read(); if (done) break; log += new TextDecoder().decode(value); }
      expect(log).toContain("public keyless mode: chain 99901, 11 tools, contracts pinned");
      expect(log).toContain(`listening on 127.0.0.1:${port}`);
      const url = `http://127.0.0.1:${port}/mcp`;
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "sbr_vault", arguments: { vault: "0x0000000000000000000000000000000000000001" } } }) });
      // contracts pinned since the 2026-12-07 deploy: the tool reaches the chain read, which fails on a dead RPC
      expect(((await r.json()) as any).result.structuredContent.error).toBe("RPC_UNAVAILABLE");
      expect((await fetch(url, { headers: { accept: "text/event-stream" } })).status).toBe(405);
      const big = "x".repeat(70_000);
      expect((await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: `{"pad":"${big}"}` })).status).toBe(413);
    } finally { p.kill(); await p.exited; }
  });
});
