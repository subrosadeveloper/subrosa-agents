// Statements read the core Hyperliquid dex too, not only the HIP-3 dex the agent trades (xyz): a master's NAV,
// positions and fills on the main dex are in its statement, and a fill is never counted twice (userFillsByTime returns
// every dex). Public info endpoint only, stubbed here.
import { describe, expect, test } from "bun:test";
import { hlReader } from "../../src/statements/hl-reader";

const MASTER = "0x00000000000000000000000000000000000000a1";
const pos = (coin: string, szi: string, value: string) => ({ position: { coin, szi, positionValue: value, entryPx: "1", liquidationPx: null, marginUsed: "10" } });
const BOOK: Record<string, unknown> = {
  xyz: { assetPositions: [pos("xyz:NVDA", "2", "300")], marginSummary: { accountValue: "1000.5" } },
  "": { assetPositions: [pos("BTC", "-0.01", "900")], marginSummary: { accountValue: "499.5" } },
};
const FILLS = [
  { coin: "xyz:NVDA", side: "B", px: "150", sz: "2", time: 2000, fee: "0.1" },
  { coin: "BTC", side: "A", px: "90000", sz: "0.01", time: 1000, fee: "0.2" },
];

function stub(seen: unknown[]): typeof fetch {
  return (async (_url: string | URL | Request, init?: RequestInit) => {
    const b = JSON.parse(String(init?.body)) as { type: string; dex?: string };
    seen.push(b);
    const body = b.type === "clearinghouseState" ? BOOK[b.dex ?? ""] : b.type === "userFillsByTime" ? FILLS : null;
    return new Response(JSON.stringify(body), { status: body === undefined ? 400 : 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

describe("statements: Hyperliquid core dex", () => {
  test("NAV, positions and fills cover the xyz dex and the core dex, each fill once", async () => {
    const seen: { type: string; dex?: string }[] = [];
    const r = await hlReader({ STATEMENTS_NET: "testnet", STATEMENTS_HL_DEX: "xyz" }, stub(seen)).read(MASTER, 0, 86_400_000);
    expect(r.navUsd).toBe(1500);
    expect(r.positions).toEqual([{ market: "xyz:NVDA", notionalUsd: 300 }, { market: "BTC", notionalUsd: -900 }]);
    expect(r.fills.map((f) => [f.market, f.side])).toEqual([["BTC", "sell"], ["xyz:NVDA", "buy"]]);
    expect(seen.filter((b) => b.type === "clearinghouseState").map((b) => b.dex).sort()).toEqual(["", "xyz"]);
  });

  test("configured for the core dex only: read once, nothing doubled", async () => {
    const seen: { type: string; dex?: string }[] = [];
    const r = await hlReader({ STATEMENTS_NET: "testnet", STATEMENTS_HL_DEX: "" }, stub(seen)).read(MASTER, 0, 86_400_000);
    expect(r.navUsd).toBe(499.5);
    expect(r.positions).toEqual([{ market: "BTC", notionalUsd: -900 }]);
    expect(r.fills.map((f) => f.market)).toEqual(["BTC"]);
    expect(seen.filter((b) => b.type === "clearinghouseState").length).toBe(1);
  });

  test("a core dex read that fails fails the venue read (written as unavailable, never a partial NAV)", async () => {
    const f = stub([]);
    const failing = (async (u: string | URL | Request, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)) as { type: string; dex?: string };
      if (b.type === "clearinghouseState" && b.dex === "") return new Response("{}", { status: 200 });
      return f(u, init);
    }) as typeof fetch;
    await expect(hlReader({ STATEMENTS_NET: "testnet", STATEMENTS_HL_DEX: "xyz" }, failing).read(MASTER, 0, 86_400_000)).rejects.toThrow();
  });
});
