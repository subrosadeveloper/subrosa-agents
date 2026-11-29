// ER-1 regression (audit PoC test_poc_hip3_dex_left.sh, web side): Hyperliquid keeps margin per dex. The web exit must
// read the xyz dex, move its USDC to the main dex with a sendAsset signed by the MASTER to the master itself, then
// withdraw3; open margin and an unreadable dex are failed steps, never a silent "nothing there".
import { afterEach, describe, expect, it, vi } from "vitest";
import { recoverTypedDataAddress, type Address } from "viem";
import { exitAll } from "../../src/wiring/exit";
import { sendAssetTypedData, parseHlState } from "../../src/wiring/exit-hl";
import { DEST, collect, finals, world } from "./exit.test-helpers";

const opts = (extra = {}) => ({ destination: DEST, confirmedDestination: DEST, ...extra });
type Book = Record<string, Record<string, { withdrawable: string; accountValue: string }>>;
/** A per-dex venue: main ("") and xyz balances per master; sendAsset moves between them, withdraw3 empties main. */
function venue(book: Book) {
  const calls: string[] = [];
  const get = (dex: string, a: Address) => (book[dex] ??= {})[a.toLowerCase()] ?? { withdrawable: "0.0", accountValue: "0.0" };
  return {
    calls, book,
    deps: {
      hlState: async (a: Address, dex: string) => { calls.push(`read:${dex || "main"}`); return { ...get(dex, a) }; },
      hlSendAsset: async (m: { address: Address }, dex: string, amt: string) => {
        calls.push(`send:${dex}->main:${amt}`);
        const f = get(dex, m.address), t = get("", m.address), n = Number(amt);
        book[dex][m.address.toLowerCase()] = { withdrawable: String(Number(f.withdrawable) - n), accountValue: String(Number(f.accountValue) - n) };
        book[""][m.address.toLowerCase()] = { withdrawable: String(Number(t.withdrawable) + n), accountValue: String(Number(t.accountValue) + n) };
      },
      hlWithdraw: async (m: { address: Address }, _d: Address, amt: string) => { calls.push(`withdraw3:${amt}`); book[""][m.address.toLowerCase()] = { withdrawable: "0", accountValue: "0" }; },
    },
  };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("ER-1 web exit reads every Hyperliquid dex", () => {
  it("500 USDC on xyz: sendAsset xyz -> main, then withdraw3 of it; nothing is left on either dex", async () => {
    const w = await world();
    const m = w.ms[0].address.toLowerCase();
    const v = venue({ "": { [m]: { withdrawable: "0.0", accountValue: "0.0" } }, xyz: { [m]: { withdrawable: "500.0", accountValue: "500.0" } } });
    const steps = finals(await collect(exitAll(w.ms.slice(0, 1), opts({ deps: w.deps(v.deps) }))));
    expect(v.calls).toEqual(["read:xyz", "send:xyz->main:500.0", "read:mkts", "read:main", "withdraw3:500"]);
    expect(steps.find((s) => s.id.startsWith("move:xyz"))?.status).toBe("ok");
    expect(steps.find((s) => s.id.startsWith("hl:"))?.status).toBe("ok");
    expect(Number(v.book.xyz[m].withdrawable) + Number(v.book[""][m].withdrawable)).toBe(0);
  });
  it("D59: 70 USDC on the Kinetiq dex mkts is moved to main and withdrawn too", async () => {
    const w = await world();
    const m = w.ms[0].address.toLowerCase();
    const v = venue({ "": { [m]: { withdrawable: "0.0", accountValue: "0.0" } }, mkts: { [m]: { withdrawable: "70.0", accountValue: "70.0" } } });
    const steps = finals(await collect(exitAll(w.ms.slice(0, 1), opts({ deps: w.deps(v.deps) }))));
    expect(v.calls).toEqual(["read:xyz", "read:mkts", "send:mkts->main:70.0", "read:main", "withdraw3:70"]);
    expect(steps.find((s) => s.id.startsWith("move:mkts"))).toMatchObject({ status: "ok", label: expect.stringContaining("Markets by Kinetiq") });
  });
  it("open positions on xyz: a failed 'free the margin' step with the held amount", async () => {
    const w = await world();
    const m = w.ms[0].address.toLowerCase();
    const v = venue({ "": {}, xyz: { [m]: { withdrawable: "0.0", accountValue: "300.0" } } });
    const steps = finals(await collect(exitAll(w.ms.slice(0, 1), opts({ deps: w.deps(v.deps) }))));
    const s = steps.find((x) => x.id.startsWith("margin:xyz"));
    expect(s?.status).toBe("failed");
    expect(s?.detail).toContain("300.0 USDC is held by open positions");
  });
  it("open positions on the main dex are reported too", async () => {
    const w = await world();
    const m = w.ms[0].address.toLowerCase();
    const v = venue({ "": { [m]: { withdrawable: "2.0", accountValue: "42.5" } }, xyz: {} });
    const steps = finals(await collect(exitAll(w.ms.slice(0, 1), opts({ deps: w.deps(v.deps) }))));
    expect(steps.find((x) => x.id.startsWith("margin:main"))?.detail).toContain("40.5 USDC");
    expect(v.calls).toContain("withdraw3:2.0");
  });
  it("xyz cannot be read: a failed step, and the main dex still withdraws", async () => {
    const w = await world();
    const m = w.ms[0].address.toLowerCase();
    const v = venue({ "": { [m]: { withdrawable: "12.5", accountValue: "12.5" } } });
    const deps = w.deps({ ...v.deps, hlState: async (a: Address, dex: string) => { if (dex) throw new Error("venue unreachable"); return v.deps.hlState(a, dex); } });
    const steps = finals(await collect(exitAll(w.ms.slice(0, 1), opts({ deps }))));
    expect(steps.find((x) => x.id.startsWith("move:xyz"))).toMatchObject({ status: "failed" });
    expect(steps.find((x) => x.id.startsWith("hl:"))?.status).toBe("ok");
  });
  it("a malformed venue answer is unreadable, never zero", () => {
    expect(() => parseHlState({ withdrawable: "5.0" })).toThrow();
    expect(() => parseHlState({})).toThrow();
    expect(parseHlState({ withdrawable: "5.0", marginSummary: { accountValue: "7.0" } })).toEqual({ withdrawable: "5.0", accountValue: "7.0" });
  });
});

describe("ER-1 sendAsset is signed by the master, to the master", () => {
  it("the default hlSendAsset posts a sendAsset whose signature recovers to the master and whose destination is the master", async () => {
    const w = await world();
    vi.stubEnv("VITE_HL_API", "http://hl.test");
    const m = w.ms[0];
    const posts: { action: Record<string, unknown>; signature: { r: string; s: string; v: number } }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u, init) => {
      const b = JSON.parse(String((init as RequestInit).body));
      if (String(u).endsWith("/info")) {
        const moved = posts.some((p) => p.action.type === "sendAsset");
        const free = b.dex && b.dex !== "xyz" ? "0.0" : (b.dex === "xyz") !== moved ? "500.0" : "0.0"; // other dexes are empty
        return new Response(JSON.stringify({ withdrawable: free, marginSummary: { accountValue: free } }), { status: 200 });
      }
      posts.push(b);
      return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    });
    const base = w.deps();
    const deps = { ...base } as Record<string, unknown>;
    delete deps.hlState; delete deps.hlSendAsset; delete deps.hlWithdraw;
    await collect(exitAll([m], opts({ deps })));
    const send = posts.find((p) => p.action.type === "sendAsset")!;
    expect(send.action).toMatchObject({ destination: m.address, sourceDex: "xyz", destinationDex: "", amount: "500.0" });
    const { typedData } = sendAssetTypedData({ master: send.action.destination as Address, sourceDex: "xyz", destinationDex: "", amountUsd: "500.0", time: send.action.nonce as number, mainnet: true });
    const sig = `${send.signature.r}${send.signature.s.slice(2)}${send.signature.v.toString(16)}` as `0x${string}`;
    expect((await recoverTypedDataAddress({ ...(typedData as never), signature: sig })).toLowerCase()).toBe(m.address.toLowerCase());
    expect(posts.map((p) => p.action.type)).toEqual(["sendAsset", "withdraw3"]);
  });
  it("the builder has no destination argument: it is always the master", () => {
    const a = "0x1111111111111111111111111111111111111111" as Address;
    const { action, typedData } = sendAssetTypedData({ master: a, sourceDex: "xyz", destinationDex: "", amountUsd: "1.5", time: 1, mainnet: false });
    expect(action.destination).toBe(a);
    expect(typedData.message.destination).toBe(a);
    expect(action.token).toBe("USDC:0xeb62eee3685fc4c43992febcd9e75443");
    expect(() => sendAssetTypedData({ master: a, sourceDex: "ev il", destinationDex: "", amountUsd: "1", time: 1, mainnet: true })).toThrow();
  });
});
