// R8: nonces strictly increasing ms per agent, never reused after restart.
import { describe, expect, test } from "bun:test";
import { NonceSource, HyperliquidAdapter } from "../../../src/venues/hyperliquid";
import { freshSigner, mockVenue, MASTER, CLOID } from "./helpers";

describe("R8 nonces", () => {
  test("strictly increasing even when the clock stalls or goes back", () => {
    let t = 1000;
    const n = new NonceSource({ now: () => t });
    const seen: number[] = [];
    for (let i = 0; i < 1000; i++) { if (i % 7 === 0) t -= 3; if (i % 11 === 0) t += 50; seen.push(n.next()); }
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThan(seen[i - 1]);
  });
  test("after restart, seeded from max(now, last persisted + 1)", () => {
    let store = 0;
    const a = new NonceSource({ now: () => 5000, persist: (x) => (store = x) });
    a.next(); a.next(); a.next();
    expect(store).toBe(5002);
    const b = new NonceSource({ now: () => 4000, lastPersisted: store, persist: (x) => (store = x) }); // clock behind
    expect(b.next()).toBe(5003);
    const c = new NonceSource({ now: () => 9000, lastPersisted: store });
    expect(c.next()).toBe(9000);
  });
  test("DR-3: a persisted nonce more than a day ahead (a forward clock jump, since fixed) is reseeded from now", () => {
    const DAY = 86_400_000, now = 1_800_000_000_000;
    let store = 0;
    const alerts: number[] = [];
    const n = new NonceSource({ now: () => now, lastPersisted: now + 2 * DAY, persist: (x) => (store = x), onReseed: (ahead) => alerts.push(ahead) });
    const first = n.next();
    // inside Hyperliquid's window (about T-2 d to T+1 d), so closes are accepted again
    expect(first).toBeGreaterThanOrEqual(now); expect(first).toBeLessThan(now + DAY);
    expect(store).toBe(first);
    expect(alerts).toEqual([2 * DAY]);
    // and still strictly increasing from there, also across a restart from the reseeded value
    const seen = [first, n.next(), n.next()];
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThan(seen[i - 1]);
    expect(new NonceSource({ now: () => now, lastPersisted: store }).next()).toBe(seen[2] + 1);
  });
  test("DR-3 control: a persisted nonce less than a day ahead keeps climbing from it (it may have been accepted)", () => {
    const DAY = 86_400_000, now = 1_800_000_000_000;
    const alerts: number[] = [];
    const n = new NonceSource({ now: () => now, lastPersisted: now + DAY - 60_000, onReseed: (a) => alerts.push(a) });
    expect(n.next()).toBe(now + DAY - 60_000 + 1);
    expect(alerts).toEqual([]);
  });
  test("is persisted before it is used", () => {
    const order: string[] = [];
    const n = new NonceSource({ now: () => 1, persist: () => order.push("persist") });
    n.next(); order.push("use");
    expect(order).toEqual(["persist", "use"]);
  });
  test("the adapter posts strictly increasing nonces", async () => {
    const v = await mockVenue();
    const ad = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: MASTER, agent: freshSigner(), fetch: v.fetch, nonce: new NonceSource({ now: () => 77 }).next });
    for (let i = 0; i < 5; i++) await ad.place({ market: "TSLA", side: "buy", usd: 50, leverage: 2, reduceOnly: false, tif: "Ioc", clientId: `0x${String(i).padStart(32, "0")}` });
    const ns = v.calls.filter((c) => c.url.endsWith("/exchange")).map((c) => c.body.nonce);
    expect(ns.length).toBe(6);
    for (let i = 1; i < ns.length; i++) expect(ns[i]).toBe(ns[i - 1] + 1);
  });
});
