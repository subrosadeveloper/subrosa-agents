// R12: on HTTP 429 back off 250 ms doubling to 8 s, never a tight loop.
import { describe, expect, test } from "bun:test";
import { postJson } from "../../../src/venues/hyperliquid";

const seq = (statuses: number[]) => {
  let i = 0;
  return (async () => new Response(JSON.stringify({ ok: true }), { status: statuses[Math.min(i++, statuses.length - 1)] })) as unknown as typeof fetch;
};

describe("R12 backoff", () => {
  test("429s wait 250, 500, ... capped at 8000 ms, then succeed", async () => {
    const waits: number[] = [];
    const out = await postJson("https://x/info", {}, { fetch: seq([429, 429, 429, 429, 429, 429, 429, 200]), sleep: async (ms) => { waits.push(ms); } });
    expect(out).toEqual({ ok: true });
    expect(waits).toEqual([250, 500, 1000, 2000, 4000, 8000, 8000]);
  });
  test("gives up after max tries with a 429 error, every retry waited", async () => {
    const waits: number[] = [];
    await expect(postJson("https://x/info", {}, { fetch: seq([429]), sleep: async (ms) => { waits.push(ms); }, maxTries: 10 })).rejects.toThrow(/429/);
    expect(waits.length).toBe(9);
    expect(waits.every((w) => w >= 250)).toBe(true);
  });
  test("non-429 errors are not retried", async () => {
    const waits: number[] = [];
    await expect(postJson("https://x/info", {}, { fetch: seq([500, 200]), sleep: async (ms) => { waits.push(ms); } })).rejects.toThrow(/500/);
    expect(waits).toEqual([]);
  });
});
