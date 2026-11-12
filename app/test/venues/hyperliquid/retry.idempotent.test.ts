// RC9 (r1-hl-02): a timed-out place() is abandoned by the runner and retried with the same cloid. The venue must
// see at most one executable order per child: the abandoned attempt stops posting, the timed-out order is looked up
// and cancelled by cloid before a retry, and a retry rebroadcasts the same signed bytes (same nonce, so Hyperliquid
// dedupes it). Time runs 100x: the runner's 10 s timeout is 100 ms; the 429 storm lasts 15 s (150 ms).
import { describe, expect, test } from "bun:test";
import { HyperliquidAdapter } from "../../../src/venues/hyperliquid";
import { freshSigner, mockVenue, MASTER, CLOID } from "./helpers";

const SCALE = 100;
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function storm(stormMs: number, opts: { known?: () => boolean } = {}) {
  let start = 0; // no storm until go()
  const vnow = () => (Date.now() - start) * SCALE;
  const usedNonces = new Set<number>();
  const executed: any[] = [];
  const cancels: string[] = [];
  const status = new Map<string, number>();
  const f = (async (url: string, init: any) => {
    const body = JSON.parse(init.body);
    if (vnow() < stormMs) return new Response("rate limited", { status: 429 });
    if (url.endsWith("/info")) {
      if (body.type === "orderStatus") {
        const oid = status.get(String(body.oid).toLowerCase());
        return Response.json(oid === undefined ? { status: "unknownOid" } : { status: "order", order: { order: { oid, cloid: body.oid }, status: "filled" } });
      }
      if (body.type === "perpDexs" || body.type === "meta" || body.type === "allMids" || body.type === "clearinghouseState") return v.fetch(url, init);
      return Response.json(null);
    }
    // Hyperliquid refuses a nonce it has seen before: same signed bytes can execute at most once
    if (usedNonces.has(body.nonce)) return Response.json({ status: "err", response: `Invalid nonce: duplicate nonce ${body.nonce}` });
    usedNonces.add(body.nonce);
    if (body.action.type === "cancelByCloid") { cancels.push(body.action.cancels[0].cloid); return Response.json({ status: "ok", response: { type: "cancel", data: { statuses: [{ error: "Order was never placed, already canceled, or filled." }] } } }); }
    if (body.action.type === "order") {
      executed.push(body);
      const oid = 1000 + executed.length;
      status.set(body.action.orders[0].c, oid);
      return Response.json({ status: "ok", response: { type: "order", data: { statuses: [{ filled: { oid, totalSz: body.action.orders[0].s, avgPx: "100" } }] } } });
    }
    return Response.json({ status: "ok", response: { type: body.action.type, data: { statuses: ["success"] } } });
  }) as unknown as typeof fetch;
  let v: Awaited<ReturnType<typeof mockVenue>>;
  return { f, executed, cancels, init: async () => { v = await mockVenue(); }, go: () => { start = Date.now(); } };
}

/** The runner's loop (R10): try at most 1 + 2 times, each attempt abandoned after the io timeout. */
async function runnerSend(ad: HyperliquidAdapter, order: any) {
  for (let attempt = 0; attempt <= 2; attempt++) {
    const r: any = await Promise.race([ad.place({ ...order }), wait(10_000 / SCALE).then(() => ({ ok: false, code: "timeout" }))]);
    if (r.ok) return r;
  }
  return { ok: false, code: "dropped" };
}

const order = { market: "TSLA", side: "buy" as const, usd: 500, leverage: 1, reduceOnly: true, tif: "Ioc" as const, clientId: CLOID };

describe("RC9 timed-out orders are never re-sent as new orders", () => {
  test("RC9 a 429 storm through every timeout fills the child exactly once", async () => {
    const s = storm(15_000);
    await s.init();
    const ad = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: MASTER, agent: freshSigner(), fetch: s.f, sleep: (ms) => wait(ms / SCALE) });
    await ad.loadMarkets();
    s.go();
    await runnerSend(ad, order);
    await wait(60_000 / SCALE); // let every abandoned attempt finish or give up
    expect(s.executed.length).toBe(1);
  });
  test("RC9 a retry after a timeout cancels by cloid first and reports the already-filled order as sent", async () => {
    const s = storm(0);
    await s.init();
    let slow = true;
    const slowFetch = (async (url: string, init: any) => {
      if (slow && url.endsWith("/exchange") && JSON.parse(init.body).action.type === "order") {
        const r = await s.f(url, init); // reaches the venue and fills
        await wait(20_000 / SCALE); // but the reply arrives after the runner's timeout
        return r;
      }
      return s.f(url, init);
    }) as unknown as typeof fetch;
    const ad = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: MASTER, agent: freshSigner(), fetch: slowFetch, sleep: (ms) => wait(ms / SCALE) });
    const first: any = await Promise.race([ad.place({ ...order }), wait(10_000 / SCALE).then(() => ({ ok: false, code: "timeout" }))]);
    expect(first).toEqual({ ok: false, code: "timeout" });
    slow = false;
    const second = await ad.place({ ...order });
    expect(second).toEqual({ ok: true, orderId: "1001" });
    expect(s.executed.length).toBe(1);
    await wait(30_000 / SCALE);
    expect(s.executed.length).toBe(1);
  });
  test("RC9 a definite venue refusal still allows a fresh retry", async () => {
    const v = await mockVenue({ exchange: (b) => (b.action.type === "order" ? { status: "ok", response: { type: "order", data: { statuses: [{ error: "Order could not immediately match against any resting orders." }] } } } : undefined) });
    const ad = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: MASTER, agent: freshSigner(), fetch: v.fetch });
    expect(await ad.place({ ...order })).toMatchObject({ ok: false, code: "ioc_no_match" });
    expect(await ad.place({ ...order })).toMatchObject({ ok: false, code: "ioc_no_match" });
    const orders = v.calls.filter((c) => c.url.endsWith("/exchange") && c.body.action.type === "order");
    expect(orders.length).toBe(2);
    expect(orders[0]!.body.nonce).not.toBe(orders[1]!.body.nonce);
  });
});
