// RC10 (r1-hl-03): one shared Hyperliquid request budget across masters. 400 masters read positions and equity in
// the same tick: one clearinghouseState per master, every 60 s window stays under the venue's 1200 weight/min, and
// a reduce-only close queued behind all of them still goes out within a second. A 429 pauses everyone (shared
// backoff) and one busy master never starves another.
import { describe, expect, test } from "bun:test";
import { HyperliquidAdapter } from "../../../src/venues/hyperliquid";
import { HlBudget, HL_IP_WEIGHT_PER_MIN, infoWeight } from "../../../src/venues/hyperliquid/budget";
import { freshSigner, mockVenue } from "./helpers";

const addr = (i: number) => `0x${(i + 1).toString(16).padStart(40, "0")}` as `0x${string}`;

async function world() {
  let t = 0;
  // fake clock; a sleep first yields a macrotask so in-flight responses land before time jumps (as in real time)
  const clock = { now: () => t, sleep: async (ms: number) => { await new Promise((r) => setTimeout(r, 0)); t += ms; } };
  const v = await mockVenue();
  const log: Array<{ t: number; w: number; type: string; user?: string }> = [];
  const f = (async (url: string, init: any) => {
    const b = JSON.parse(init.body);
    const type = url.endsWith("/exchange") ? `x:${b.action.type}` : b.type;
    log.push({ t, w: url.endsWith("/exchange") ? 1 : infoWeight(b.type), type, user: b.user });
    return v.fetch(url, init);
  }) as unknown as typeof fetch;
  const budget = new HlBudget({ now: clock.now, sleep: clock.sleep });
  const mk = (i: number) => new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: addr(i), agent: freshSigner(), fetch: f, sleep: clock.sleep, budget } as any);
  const maxWindow = () => {
    let max = 0;
    for (const a of log) max = Math.max(max, log.filter((b) => b.t >= a.t && b.t < a.t + 60_000).reduce((s, b) => s + b.w, 0));
    return max;
  };
  return { log, mk, maxWindow, now: clock.now, budget };
}

describe("RC10 shared request budget", () => {
  test("RC10 400 masters: one clearinghouseState each, under 1200 weight/min, and a close is still sent within 1 s", async () => {
    const w = await world();
    const ads = Array.from({ length: 401 }, (_, i) => w.mk(i));
    await ads[400]!.loadMarkets(); // the closing master already knows its market
    const tick = ads.slice(0, 400).map((a) => Promise.all([a.positions(), a.equityUsd()]));
    const before = w.log.length;
    const close = ads[400]!.place({ market: "TSLA", side: "buy", usd: 100, leverage: 1, reduceOnly: true, tif: "Ioc", clientId: `0x${"ab".repeat(16)}` });
    await close;
    const sentAt = w.log.find((x, i) => i >= before && x.type === "x:order")!.t;
    expect(sentAt).toBeLessThanOrEqual(1000);
    await Promise.all(tick);
    const perMaster = new Map<string, number>();
    for (const x of w.log) if (x.type === "clearinghouseState" && x.user) perMaster.set(x.user, (perMaster.get(x.user) ?? 0) + 1);
    expect(perMaster.get(addr(7).toLowerCase()) ?? perMaster.get(addr(7))).toBe(1);
    expect(Math.max(...perMaster.values())).toBeLessThanOrEqual(2); // the closing master also reads its held size
    expect(w.maxWindow()).toBeLessThanOrEqual(HL_IP_WEIGHT_PER_MIN);
  });
  test("RC10 one busy master never starves another (round-robin)", async () => {
    const w = await world();
    const busy = w.mk(0), quiet = w.mk(1);
    const flood = Array.from({ length: 300 }, () => busy.info({ type: "meta", dex: "xyz" }));
    await quiet.info({ type: "perpDexs" });
    const idx = w.log.findIndex((x) => x.type === "perpDexs");
    expect(w.log.slice(0, idx).filter((x) => x.type === "meta").length).toBeLessThanOrEqual(12);
    await Promise.all(flood);
    expect(w.maxWindow()).toBeLessThanOrEqual(HL_IP_WEIGHT_PER_MIN);
  });
  test("RC10 a 429 pauses the shared budget, not just one request", async () => {
    let t = 0, calls = 0;
    const budget = new HlBudget({ now: () => t, sleep: async (ms) => { t += ms; } });
    const f = (async () => (++calls === 1 ? new Response("", { status: 429 }) : Response.json({ ok: 1 }))) as unknown as typeof fetch;
    const a = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: addr(1), agent: freshSigner(), fetch: f, sleep: async (ms) => { t += ms; }, budget } as any);
    await a.info({ type: "exchangeStatus" });
    const t0 = t;
    expect(t0).toBeGreaterThanOrEqual(250);
    budget.penalize(1000);
    await budget.acquire(2, 2, "someone-else");
    expect(t).toBeGreaterThanOrEqual(t0 + 1000);
  });
});
