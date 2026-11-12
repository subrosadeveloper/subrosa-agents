// RC6 (r1-hl-01): size from the reference mid, never from the 5% slipped IOC limit; a full reduce-only close asks
// for exactly the held size (fixture: xyz:TSLA szi -1.417, positionValue 540.35878).
import { describe, expect, test } from "bun:test";
import { HyperliquidAdapter } from "../../../src/venues/hyperliquid";
import { freshSigner, mockVenue, MASTER } from "./helpers";

const HELD = 1.417;
const MID = 540.35878 / HELD; // the venue's own mark for the held short
const LOT = 0.001; // xyz:TSLA szDecimals 3
let n = 0; // one cloid per child: a reused cloid is the same child (RC9)
const cloid = () => `0x${(++n).toString(16).padStart(32, "0")}` as `0x${string}`;
const o = (x: object = {}) => ({ market: "TSLA", side: "sell" as const, usd: 1000, leverage: 2, reduceOnly: false, tif: "Ioc" as const, clientId: cloid(), ...x });

async function setup(over: { ch?: () => unknown } = {}) {
  const v = await mockVenue({
    info: (b) => {
      if (b.type === "allMids") return { "xyz:TSLA": String(MID) };
      if (b.type === "clearinghouseState" && over.ch) return over.ch();
      return undefined;
    },
  });
  const ad = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: MASTER, agent: freshSigner(), fetch: v.fetch });
  const sent = () => (ad.posted.at(-1) as any).orders[0];
  return { ad, v, sent };
}

describe("RC6 sizing from the reference price", () => {
  test("RC6 a sell open never exceeds its USD budget at mid (and is not short by more than a lot)", async () => {
    const { ad, sent } = await setup();
    for (const usd of [10.5, 100, 1000, 10_000]) {
      expect(await ad.place(o({ usd }))).toMatchObject({ ok: true });
      const notional = Number(sent().s) * MID;
      expect(notional).toBeLessThanOrEqual(usd + 1e-9);
      expect(notional).toBeGreaterThan(usd - LOT * MID - 1e-9);
      expect(Number(sent().p)).toBeLessThan(MID); // the limit still crosses the mid
    }
  });
  test("RC6 a buy open spends its USD budget at mid, not 95% of it", async () => {
    const { ad, sent } = await setup();
    expect(await ad.place(o({ side: "buy", usd: 1000 }))).toMatchObject({ ok: true });
    const notional = Number(sent().s) * MID;
    expect(notional).toBeLessThanOrEqual(1000 + 1e-9);
    expect(notional).toBeGreaterThan(1000 - LOT * MID - 1e-9);
    expect(Number(sent().p)).toBeGreaterThan(MID);
  });
  test("RC6 a full reduce-only close of the held short asks for exactly |szi|", async () => {
    const { ad, sent } = await setup();
    expect(await ad.place(o({ side: "buy", usd: 540.35878, reduceOnly: true }))).toMatchObject({ ok: true });
    expect(sent().s).toBe("1.417");
    expect(sent().r).toBe(true);
    // a close sized off a slightly lower mark still closes the whole position
    expect(await ad.place(o({ side: "buy", usd: 540.35878 * 0.99, reduceOnly: true }))).toMatchObject({ ok: true });
    expect(sent().s).toBe("1.417");
    // more than held is capped at the held size
    expect(await ad.place(o({ side: "buy", usd: 5000, reduceOnly: true }))).toMatchObject({ ok: true });
    expect(sent().s).toBe("1.417");
  });
  test("RC6 a partial reduce-only close stays partial", async () => {
    const { ad, sent } = await setup();
    expect(await ad.place(o({ side: "buy", usd: 540.35878 / 2, reduceOnly: true }))).toMatchObject({ ok: true });
    expect(Number(sent().s)).toBeCloseTo(HELD / 2, 2);
  });
  test("RC6 a failed position read never blocks a reduce-only close", async () => {
    const { ad, sent } = await setup({ ch: () => new Response("boom", { status: 500 }) });
    expect(await ad.place(o({ side: "buy", usd: 540.35878, reduceOnly: true }))).toMatchObject({ ok: true });
    expect(Number(sent().s)).toBeGreaterThan(HELD * 0.99);
  });
});
