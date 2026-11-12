// RC6 (r1-arcus-02): quantity from the reference price, never from the 5% slipped limit; a full reduce-only close
// asks for exactly the held size (Arcus rejects a reduce-only order that would open or increase a position).
import { describe, expect, test } from "bun:test";
import { MARKETS, adapter, mockFetch, order } from "./helpers";

const TSLA = MARKETS.find((m: any) => m.marketDisplayName === "TSLA-USD");
const REF = Number(TSLA.oraclePrice ?? TSLA.markPrice); // RC12: the oracle is the reference
const STEP = Number(TSLA.stepSize);
const HELD = "0.2500000";

function venue(pos: unknown = { "TSLA-USD": { marketDisplayName: "TSLA-USD", side: "LONG", size: HELD, markPx: TSLA.markPrice, averageEntryPrice: "380" } }, status = 200) {
  const m = mockFetch((c) => (c.method === "GET" && c.url.includes("/v1/positions") ? { status, body: status === 200 ? { positions: pos } : "boom" } : undefined));
  const ad = adapter(m.f);
  const sent = () => JSON.parse(ad.posted.at(-1)!.body);
  return { ad, sent };
}
const o = (x: object = {}) => order({ market: "TSLA", side: "sell", usd: 1000, limitPx: undefined, tif: "Ioc", ...x });

describe("RC6 Arcus sizing from the reference price", () => {
  test("RC6 arcus: q*ref <= usd on both sides and within one step", async () => {
    const { ad, sent } = venue({});
    for (const side of ["buy", "sell"] as const) {
      for (const usd of [10, 100, 1000, 25_000]) {
        expect(await ad.place(o({ side, usd }))).toMatchObject({ ok: true });
        const notional = Number(sent().quantity) * REF;
        expect(notional).toBeLessThanOrEqual(usd + 1e-6);
        expect(notional).toBeGreaterThan(usd - STEP * REF - 1e-6);
      }
    }
  });
  test("RC6 arcus: a full reduce-only close of a long sells exactly the held size", async () => {
    const { ad, sent } = venue();
    const heldUsd = Number(HELD) * REF;
    for (const usd of [heldUsd, heldUsd * 0.99, heldUsd * 3]) {
      expect(await ad.place(o({ usd, reduceOnly: true }))).toMatchObject({ ok: true });
      expect(sent().quantity).toBe("0.25");
      expect(sent().reduceOnly).toBe(true);
    }
  });
  test("RC6 arcus: a partial reduce-only close stays partial", async () => {
    const { ad, sent } = venue();
    expect(await ad.place(o({ usd: (Number(HELD) * REF) / 2, reduceOnly: true }))).toMatchObject({ ok: true });
    expect(Number(sent().quantity)).toBeCloseTo(0.125, 3);
  });
  test("RC6 arcus: a failed position read never blocks a reduce-only close", async () => {
    const { ad, sent } = venue(undefined, 500);
    expect(await ad.place(o({ usd: Number(HELD) * REF, reduceOnly: true }))).toMatchObject({ ok: true });
    expect(Number(sent().quantity)).toBeGreaterThan(0.24);
  });
});
