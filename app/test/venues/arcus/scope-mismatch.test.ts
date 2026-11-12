// R5: every signed request carries the scoped accountIndex; a 403 is surfaced as scope_mismatch and never retried,
// with this or any other index.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mapArcusError } from "../../../src/venues/arcus";
import { FIX, adapter, mockFetch, order } from "./helpers";

describe("R5 scope mismatch", () => {
  test("every order, cancel and cancelAll carries accountIndex and ai = the scoped index", async () => {
    const { f, calls } = mockFetch();
    const a = adapter(f, 4);
    await a.place(order()); await a.place(order({ reduceOnly: true, side: "sell", tif: "Ioc", limitPx: undefined }));
    await a.cancel("SPX", order().clientId); await a.cancelAll();
    await a.positions(); await a.fills(0); await a.equityUsd();
    const nonMarket = calls.filter((c) => !c.url.includes("/v1/markets"));
    expect(nonMarket.length).toBe(8); // the reduce-only order reads /v1/positions first (RC6), scoped too
    for (const c of nonMarket) {
      if (c.method === "POST") expect(JSON.parse(c.body!).accountIndex).toBe(4);
      else expect(new URL(c.url).searchParams.get("accountIndex")).toBe("4");
    }
  });
  test("a 403 is scope_mismatch and is sent exactly once", async () => {
    const recorded = JSON.parse(readFileSync(`${FIX}key-cannot-withdraw.json`, "utf8")).orderOnIndex2;
    expect(recorded.status).toBe(403);
    const { f, calls } = mockFetch((c) => c.url.includes("placeOrder") ? { status: 403, body: recorded.body } : undefined);
    const r = await adapter(f, 1).place(order());
    expect(r).toEqual({ ok: false, code: "scope_mismatch", raw: recorded.body });
    expect(calls.filter((c) => c.url.includes("placeOrder")).length).toBe(1);
  });
  test("error mapping is stable", () => {
    const m = (status: number, json: unknown) => mapArcusError({ status, json, text: JSON.stringify(json) });
    expect(m(403, { error: "account_index does not match API key account" })).toBe("scope_mismatch");
    expect(m(403, { error: "forbidden", code: "GEO_RESTRICTED" })).toBe("geo_restricted");
    expect(m(401, { error: "API key expired" })).toBe("key_expired");
    expect(m(401, { error: "invalid signature" })).toBe("auth_failed");
    expect(m(503, { error: "Order placement temporarily disabled" })).toBe("venue_closed");
    expect(m(400, { error: "x", errorType: "ReduceOnly" })).toBe("reduce_only_would_increase");
    expect(m(200, { status: "REJECTED", rejectionReason: "UNDERCOLLATERALIZED" })).toBe("insufficient_margin");
    expect(m(409, { error: "replay" })).toBe("replay");
  });
  test("429 backs off and retries; nothing else does", async () => {
    let n = 0;
    const { f, calls } = mockFetch((c) => c.url.includes("placeOrder") ? (++n < 3 ? { status: 429, body: { retryAfterMs: 5 } } : undefined) : undefined);
    const r = await adapter(f, 1).place(order());
    expect(r.ok).toBe(true);
    expect(calls.filter((c) => c.url.includes("placeOrder")).length).toBe(3);
  });
});
