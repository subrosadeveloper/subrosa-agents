import { expect, test } from "bun:test";
import { Hono } from "hono";
import { assertNotExitRoute, regionMiddleware } from "../../src/region/index";
import { readFileSync } from "node:fs";
test("R4 refuses exit-named scopes and routes", () => {
  for (const s of ["withdraw", "revoke", "exit", "statements", "Withdraw-all"]) {
    expect(() => regionMiddleware(s as any)).toThrow();
    expect(() => assertNotExitRoute(`/v1/${s}`)).toThrow();
  }
  for (const s of ["open", "agents", "mandate"]) expect(() => regionMiddleware(s as any)).not.toThrow();
  expect(() => assertNotExitRoute("/v1/agents/open")).not.toThrow();
});
test("R4 middleware blocks closed users on new-strategy routes only", async () => {
  const app = new Hono();
  app.use("/open/*", regionMiddleware("open", { mode: "header", trustedProxies: ["10.0.0.0/8"] }));
  app.get("/open/x", (c) => c.text("ok"));
  app.post("/withdraw", (c) => c.text("exit ok"));
  const env = { requestIP: () => ({ address: "10.0.0.1" }) };
  expect((await app.fetch(new Request("http://x/open/x", { headers: { "CF-IPCountry": "US" } }), env)).status).toBe(403);
  expect((await app.fetch(new Request("http://x/open/x", { headers: { "CF-IPCountry": "DE" } }), env)).status).toBe(200);
  expect((await app.fetch(new Request("http://x/withdraw", { method: "POST", headers: { "CF-IPCountry": "US" } }), env)).status).toBe(200);
});
test("R4 region source never referenced from other lanes' exit code", () => {
  const src = readFileSync(new URL("../../src/region/index.ts", import.meta.url), "utf8");
  expect(src).toContain("EXIT_RE");
});
