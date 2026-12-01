// Rows 46, 48, 61 and DEV-TIPS T:14-19: the keeper as two backends behind one interface (1 = direct Hyperliquid API,
// W1; 2 = ElysiumCoreWriter intents, a stub until the predeploy exists), intent nonces, and idempotent callbacks
// deduped by intent nonce.
import { describe, expect, test } from "bun:test";
import { MemorySealer } from "../../src/enclave/sealer";
import { CallbackDedupe, CoreWriterKeeper, HlApiKeeper, IntentNonces, type KeeperBackend, type KeeperIntent } from "../../src/venues/keeper";
import type { VenueAdapter } from "../../src/venues/types";
import { addMaster, makeEnv, venueOf } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0);
const ROOT = new Uint8Array(32).fill(7);
const MASTER = "0x0000000000000000000000000000000000000005" as const;

class Recording implements KeeperBackend {
  readonly kind = "hl-api" as const;
  intents: KeeperIntent[] = [];
  private inner = new HlApiKeeper();
  submit(i: KeeperIntent, a: VenueAdapter) { this.intents.push(i); return this.inner.submit(i, a); }
}

async function hedge(keeper?: KeeperBackend) {
  const env = await makeEnv({ ioTimeoutMs: 50, sealer: new MemorySealer(ROOT), keeper });
  const m = await addMaster(env, T0 - 1000, "protect", { dropPct: 5, coverRatio: 1, stocks: ["NVDA"] }, "hl-tradexyz", MASTER);
  env.feeds.snap = { prices: { NVDA: 100 }, highs20d: {}, stockExposureUsd: { NVDA: 9000 } };
  await env.runner.tick(T0);
  env.feeds.snap = { ...env.feeds.snap, prices: { NVDA: 90 } };
  for (let i = 1; i <= 30; i++) await env.runner.tick(T0 + i * 60_000);
  return { env, m };
}

describe("keeper interface in the runner", () => {
  test("every child goes through the keeper backend with its own increasing intent nonce", async () => {
    const k = new Recording();
    const { env, m } = await hedge(k);
    const placed = venueOf(env, m).orders;
    expect(k.intents.length).toBeGreaterThan(0);
    expect(k.intents.length).toBe(placed.length);
    const ns = k.intents.map((i) => i.nonce);
    for (let i = 1; i < ns.length; i++) expect(ns[i] > ns[i - 1]).toBe(true);
    expect(k.intents.every((i) => i.masterId.toLowerCase() === m.toLowerCase() && i.venue === "hl-tradexyz")).toBe(true);
    expect(k.intents.map((i) => i.order.clientId)).toEqual(placed.map((o) => o.clientId));
  });
  test("backend 2 (CoreWriter stub) refuses every child: nothing reaches the venue, the run carries on", async () => {
    const { env, m } = await hedge(new CoreWriterKeeper(() => {}));
    expect(venueOf(env, m).orders.length).toBe(0);
    const sends = (await env.log.verified("2026-11-17")).filter((e) => e.kind === "send").map((e) => e.venueResults[0] as { ok: boolean; code?: string });
    expect(sends.length).toBeGreaterThan(0);
    expect(sends.every((s) => !s.ok && s.code === "corewriter_unavailable")).toBe(true);
  });
});

describe("intent nonces and callback dedupe", () => {
  test("nonces strictly increase; a later clock never reuses one", () => {
    const a = IntentNonces.fromClockMs(1000), b = IntentNonces.fromClockMs(1001);
    const xs = [a.next(), a.next(), a.next()];
    expect(xs).toEqual([1_000_000n, 1_000_001n, 1_000_002n]);
    expect(b.next() > xs[2]).toBe(true);
  });
  test("a callback delivered twice is handled once; a failing handler is retried on the next delivery", async () => {
    const got: bigint[] = [];
    const k = new CoreWriterKeeper((cb) => { got.push(cb.nonce); });
    expect(await k.callback({ master: "0xa", nonce: 7n, ok: true })).toBe(true);
    expect(await k.callback({ master: "0xa", nonce: 7n, ok: true })).toBe(false);
    expect(await k.callback({ master: "0xa", nonce: 5n, ok: false, code: "x" })).toBe(true); // late, out of order
    expect(got).toEqual([7n, 5n]);
    const d = new CallbackDedupe();
    let n = 0;
    await expect(d.handle(9n, () => { n++; throw new Error("boom"); })).rejects.toThrow("boom");
    expect(await d.handle(9n, () => { n++; })).toBe(true);
    expect(n).toBe(2);
  });
  test("bounded memory: past the cap an old nonce still counts as handled", async () => {
    const d = new CallbackDedupe(3);
    for (const x of [1n, 2n, 3n, 4n, 5n]) expect(await d.handle(x, () => {})).toBe(true);
    for (const x of [1n, 2n, 3n, 4n, 5n]) expect(await d.handle(x, () => {})).toBe(false);
  });
});

describe("CoreWriter callback escrow (B:181, B:282)", () => {
  test("the escrow outcome counts once per nonce: a duplicate callback adds nothing; a failed handler counts nothing", async () => {
    const seen: bigint[] = [];
    let fail = true;
    const k = new CoreWriterKeeper((cb) => { if (cb.nonce === 2n && fail) throw new Error("down"); seen.push(cb.nonce); });
    expect(await k.callback({ master: "0xa", nonce: 1n, ok: true, paidWei: 250n, refundedWei: 750n })).toBe(true);
    expect(await k.callback({ master: "0xa", nonce: 1n, ok: true, paidWei: 250n, refundedWei: 750n })).toBe(false);
    await expect(k.callback({ master: "0xa", nonce: 2n, ok: false, paidWei: 100n, refundedWei: 900n })).rejects.toThrow("down");
    expect(k.escrow).toEqual({ paidWei: 250n, refundedWei: 750n });
    fail = false;
    expect(await k.callback({ master: "0xa", nonce: 2n, ok: false, paidWei: 100n, refundedWei: 900n })).toBe(true);
    expect(k.escrow).toEqual({ paidWei: 350n, refundedWei: 1650n });
    expect(seen).toEqual([1n, 2n]);
    await expect(k.callback({ master: "0xa", nonce: 3n, ok: true, paidWei: -1n })).rejects.toThrow("negative escrow amount");
  });
});
