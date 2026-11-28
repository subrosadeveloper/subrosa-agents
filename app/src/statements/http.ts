// Public statements API (R7). Only whole-epoch bundles are served, so a reader's request says nothing about which
// leaf is theirs. There is no per-tag or per-item route. The access log keeps method, path and status: no IP, no
// headers, no query string.
import { Hono } from "hono";
import { cors } from "../cors";
import type { BundleStore } from "./store";
import type { Hex } from "./types";

export function statementsApi(o: { store: BundleStore; bookId: Hex; accessLog?: (line: string) => void; corsOrigins?: readonly string[] }) {
  const app = new Hono();
  app.use("*", cors(o.corsOrigins ?? []));
  const log = o.accessLog ?? ((l: string) => console.log(l));
  app.use("*", async (c, next) => {
    await next();
    log(`${c.req.method} ${new URL(c.req.url).pathname} ${c.res.status}`);
  });
  app.get("/v1/epochs/latest", async (c) => {
    const epoch = await o.store.latestPosted(o.bookId);
    // none posted yet is a normal answer, not an error: a page polling it must not log a failed request
    if (!epoch) return c.json({ bookId: o.bookId, epoch: null });
    const s = (await o.store.get(o.bookId, epoch))!;
    return c.json({ bookId: o.bookId, epoch, root: s.bundle.root, dataHash: s.bundle.dataHash, count: s.bundle.count, txHash: s.txHash });
  });
  app.get("/v1/epochs/:epoch/bundle", async (c) => {
    const p = c.req.param("epoch");
    if (!/^[1-9]\d{0,9}$/.test(p)) return c.json({ error: "bad epoch" }, 400);
    const s = await o.store.get(o.bookId, Number(p));
    if (!s || !s.txHash) return c.json({ error: "not posted" }, 404);
    return c.body(s.json, 200, { "content-type": "application/json", "cache-control": "public, max-age=86400" });
  });
  app.notFound((c) => c.json({ error: "not found" }, 404));
  return app;
}
