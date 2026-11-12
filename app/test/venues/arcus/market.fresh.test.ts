// RC12 (r1-arcus-01): the Arcus market snapshot (oracle/mark price, status, listing) is refreshed on a short TTL
// (<= 30 s) and an order is never priced or gated on a stale snapshot.
import { describe, expect, test } from "bun:test";
import { MARKETS, adapter } from "./helpers";

const base = MARKETS.find((m: any) => m.marketDisplayName === "TSLA-USD");
function venue() {
  const st = { ref: "100", status: "ONLINE", down: false, marketsCalls: 0, t: 1_794_000_000_000 };
  const f = (async (url: string, init: any) => {
    if (String(url).includes("/v1/markets")) {
      st.marketsCalls++;
      if (st.down) return new Response("down", { status: 503 });
      return Response.json({ markets: [{ ...base, markPrice: st.ref, oraclePrice: st.ref, status: st.status }] });
    }
    if ((init?.method ?? "GET") === "GET") return Response.json({ positions: { "TSLA-USD": { marketDisplayName: "TSLA-USD", side: "LONG", size: "10", markPx: st.ref } } });
    return Response.json({ orderId: "00aa", status: "PENDING" }, { status: 202 });
  }) as unknown as typeof fetch;
  const ad = adapter(f, 1, { now: () => st.t });
  const sent = () => JSON.parse(ad.posted.at(-1)!.body);
  return { st, ad, sent };
}
let n = 0;
const o = (x: object = {}) => ({ market: "TSLA", side: "buy" as const, usd: 100, leverage: 1, reduceOnly: false, tif: "Ioc" as const, clientId: `0x${(++n).toString(16).padStart(32, "0")}` as `0x${string}`, ...x });

describe("RC12 Arcus market snapshot freshness", () => {
  test("RC12 a 20% move between orders: the reduce-only sell is priced off the new reference", async () => {
    const v = venue();
    expect(await v.ad.place(o())).toMatchObject({ ok: true });
    expect(Number(v.sent().price)).toBeCloseTo(105, 1);
    v.st.ref = "80"; v.st.t += 31_000;
    expect(await v.ad.place(o({ side: "sell", reduceOnly: true }))).toMatchObject({ ok: true });
    expect(Number(v.sent().price)).toBeCloseTo(76, 1);
    expect(v.st.marketsCalls).toBe(2);
  });
  test("RC12 a market that went OFFLINE refuses new risk on the next order", async () => {
    const v = venue();
    expect(await v.ad.place(o())).toMatchObject({ ok: true });
    v.st.status = "OFFLINE"; v.st.t += 31_000;
    expect(await v.ad.place(o())).toMatchObject({ ok: false, code: "venue_closed" });
  });
  test("RC12 a failed refresh never executes on a snapshot older than 30 s", async () => {
    const v = venue();
    expect(await v.ad.place(o())).toMatchObject({ ok: true });
    v.st.down = true; v.st.t += 31_000;
    const posted = v.ad.posted.length;
    expect(await v.ad.place(o())).toMatchObject({ ok: false });
    expect(await v.ad.place(o({ side: "sell", reduceOnly: true }))).toMatchObject({ ok: false });
    expect(v.ad.posted.length).toBe(posted);
    v.st.down = false;
    expect(await v.ad.place(o({ side: "sell", reduceOnly: true }))).toMatchObject({ ok: true }); // recovers next try
  });
  test("RC12 cancel never waits on a market refresh", async () => {
    const v = venue();
    await v.ad.place(o());
    v.st.down = true; v.st.t += 3_600_000;
    expect(await v.ad.cancel("TSLA", o().clientId)).toEqual({ ok: true });
  });
});

describe("RC12 a stale snapshot with a caller limit", () => {
  test("RC12 a reduce-only order with its own limit still goes out; an opening one does not", async () => {
    const v = venue();
    await v.ad.place(o());
    v.st.down = true; v.st.t += 3_600_000;
    expect(await v.ad.place(o({ side: "sell", reduceOnly: true, limitPx: 95 }))).toMatchObject({ ok: true });
    expect(await v.ad.place(o({ limitPx: 105 }))).toMatchObject({ ok: false, code: "stale_market" });
  });
});
