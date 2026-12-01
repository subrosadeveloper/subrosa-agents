// R7: the HTTP API only serves whole-epoch bundles; there is no per-tag route; access logs keep no IP.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sealBundle } from "../../src/statements/build";
import { statementsApi } from "../../src/statements/http";
import { MemoryStore } from "../../src/statements/store";
import { makeHolder, stmt } from "./helpers";

const BOOK = `0x${"dd".repeat(32)}` as const;

async function setup() {
  const store = new MemoryStore(), lines: string[] = [];
  const hs = [makeHolder(0), makeHolder(1)];
  const b = sealBundle(BOOK, 1, "2026-11-02", hs.map((h) => ({ secret: h.holder.secret, recipientPublicKey: h.holder.statementPublicKey, statement: stmt(1) })));
  await store.put(b); await store.setTx(BOOK, 1, `0x${"01".repeat(32)}`);
  await store.put(sealBundle(BOOK, 2, "2026-11-03", [])); // built, not posted yet
  return { app: statementsApi({ store, bookId: BOOK, accessLog: (l) => lines.push(l) }), lines, b };
}

describe("R7 privacy of reads", () => {
  test("no epoch posted yet: latest answers 200 with epoch null, not an error", async () => {
    const app = statementsApi({ store: new MemoryStore(), bookId: BOOK, accessLog: () => {} });
    const r = await app.request("/v1/epochs/latest");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ bookId: BOOK, epoch: null });
  });
  test("whole bundle and latest are served; an unposted epoch is not", async () => {
    const { app, b } = await setup();
    const r = await app.request("/v1/epochs/1/bundle");
    expect(r.status).toBe(200);
    expect((await r.json()).items.length).toBe(b.items.length);
    expect(await (await app.request("/v1/epochs/latest")).json()).toMatchObject({ epoch: 1, root: b.root, count: 2 });
    expect((await app.request("/v1/epochs/2/bundle")).status).toBe(404);
  });

  test("every per-tag or per-item shape is 404, and a tag query is ignored", async () => {
    const { app, b } = await setup();
    const tag = b.items[0].tag;
    for (const p of [`/v1/tags/${tag}`, `/v1/epochs/1/items/0`, `/v1/epochs/1/leaf/${tag}`, `/v1/epochs/1/bundle/${tag}`, `/v1/statements/${tag}`, `/v1/epochs/1/proof`])
      expect((await app.request(p)).status).toBe(404);
    const q = await (await app.request(`/v1/epochs/1/bundle?tag=${tag}`)).json();
    expect(q.items.length).toBe(2);
    for (const m of ["POST", "PUT", "DELETE"]) expect((await app.request("/v1/epochs/1/bundle", { method: m })).status).toBe(404);
  });

  test("access log: method, path, status only; no IP, no forwarded header, no query", async () => {
    const { app, lines, b } = await setup();
    await app.request(`/v1/epochs/1/bundle?tag=${b.items[0].tag}`, { headers: { "x-forwarded-for": "203.0.113.7", "cf-connecting-ip": "198.51.100.9", "user-agent": "probe/1" } });
    expect(lines.at(-1)).toBe("GET /v1/epochs/1/bundle 200");
    for (const l of lines) expect(l).not.toMatch(/203\.0\.113|198\.51\.100|probe|tag=/);
  });

  test("source: only the two GET routes exist (plus the one write, holder registration, which reads nothing back)", () => {
    const src = readFileSync(join(import.meta.dir, "../../src/statements/http.ts"), "utf8");
    expect([...src.matchAll(/app\.(get|post|put|delete|all|on)\(/g)].map((m) => m[0])).toEqual(["app.get(", "app.get(", "app.post("]);
    expect(src).toContain("app.post(HOLDERS_PATH, registerHandler(o.register))");
    expect(src).not.toMatch(/remoteAddr|requestIP|x-forwarded|cf-connecting/i);
  });
});
