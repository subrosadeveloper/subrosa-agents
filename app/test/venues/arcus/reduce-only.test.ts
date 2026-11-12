// R7: reduce-only is passed through and never blocked by the adapter. The open gate, OFFLINE status and min notional
// apply to opening orders only; a venue refusal comes back as a code (venue_closed for 503), sent once, never looped.
import { describe, expect, test } from "bun:test";
import { MARKETS, adapter, mockFetch, order } from "./helpers";

const offline = MARKETS.map((m: any) => ({ ...m, status: "OFFLINE", isOutsideRth: true }));

describe("R7 reduce-only", () => {
  test("reduce-only goes out with r=1 and reduceOnly:true even when the gate is shut and the market OFFLINE", async () => {
    const { f, calls } = mockFetch(undefined, offline);
    const a = adapter(f, 1, { gate: () => false });
    const r = await a.place(order({ reduceOnly: true, side: "sell", usd: 1, tif: "Ioc", limitPx: undefined }));
    expect(r.ok).toBe(true);
    const sent = calls.find((c) => c.url.includes("placeOrder"))!;
    expect(JSON.parse(sent.body!).reduceOnly).toBe(true);
    expect(a.posted.length).toBe(1);
  });
  test("opening orders are held by the gate and by OFFLINE, without a request", async () => {
    const shut = mockFetch();
    expect(await adapter(shut.f, 1, { gate: () => false }).place(order())).toEqual({ ok: false, code: "gate_closed", raw: null });
    const off = mockFetch(undefined, offline);
    expect((await adapter(off.f, 1).place(order())).ok).toBe(false);
    expect([...shut.calls, ...off.calls].some((c) => c.url.includes("placeOrder"))).toBe(false);
  });
  test("a venue 503 on a reduce-only order is venue_closed, sent once", async () => {
    const { f, calls } = mockFetch((c) => c.url.includes("placeOrder") ? { status: 503, body: { error: "Order placement temporarily disabled" } } : undefined);
    const r = await adapter(f, 1).place(order({ reduceOnly: true, side: "sell" }));
    expect(r.ok).toBe(false); if (!r.ok) expect(r.code).toBe("venue_closed");
    expect(calls.filter((c) => c.url.includes("placeOrder")).length).toBe(1);
  });
  test("recorded testnet answer: a reduce-only order is evaluated by the engine, not refused as closed", async () => {
    const j = await Bun.file(new URL("../../fixtures/arcus/live-order.json", import.meta.url).pathname).json();
    expect(j.reduceOnlyOutsideRth.result.code).not.toBe("venue_closed");
  });
});
