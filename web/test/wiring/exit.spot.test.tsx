// P-I-01 / P-I-02 / P-I-04 (port review r1): the web exit reads HyperCore spot (where a HyperEVM deposit lands) and
// every dex perpDexs lists, moves spot USDC to perp with a usdClassTransfer signed by the MASTER, shows HYPE held by a
// vault, and the pages say how long each leg takes. Unreadable spot or dex list is a failed step, never "nothing there".
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { recoverTypedDataAddress, type Address } from "viem";
import { exitAll } from "../../src/wiring/exit";
import { parsePerpDexs, parseSpot, sendAssetTypedData, usdClassTransferTypedData } from "../../src/wiring/exit-hl";
import { App } from "../../src/App";
import { mocks } from "../../src/mocks";
import { DEST, collect, finals, world } from "./exit.test-helpers";

const opts = (extra = {}) => ({ destination: DEST, confirmedDestination: DEST, ...extra });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("P-I-01 web exit reads Hyperliquid spot and every dex", () => {
  it("500 USDC in spot: a usdClassTransfer signed by the master (toPerp), then withdraw3 of it", async () => {
    const w = await world();
    vi.stubEnv("VITE_HL_API", "http://hl.test");
    const m = w.ms[0];
    const posts: { action: Record<string, unknown>; signature: { r: string; s: string; v: number } }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_u, init) => {
      const b = JSON.parse(String((init as RequestInit).body));
      const moved = posts.some((p) => p.action.type === "usdClassTransfer");
      if (b.type === "spotClearinghouseState") return new Response(JSON.stringify({ balances: [{ coin: "USDC", token: 0, total: moved ? "0.0" : "500.0", hold: "0.0" }] }));
      if (b.type === "perpDexs") return new Response(JSON.stringify([null, { name: "xyz" }, { name: "mkts" }]));
      if (b.type === "clearinghouseState") { const f = !b.dex && moved ? "500.0" : "0.0"; return new Response(JSON.stringify({ withdrawable: f, marginSummary: { accountValue: f } })); }
      posts.push(b);
      return new Response(JSON.stringify({ status: "ok" }));
    });
    const deps = { ...w.deps() } as Record<string, unknown>;
    for (const k of ["hlState", "hlSendAsset", "hlWithdraw", "hlDexes", "hlSpot", "hlToPerp", "hlCollateral"]) delete deps[k];
    const steps = finals(await collect(exitAll([m], opts({ deps }))));
    expect(posts.map((p) => p.action.type)).toEqual(["usdClassTransfer", "withdraw3"]);
    const c = posts[0];
    expect(c.action).toMatchObject({ amount: "500.0", toPerp: true });
    expect(c.action).not.toHaveProperty("destination");
    const { typedData } = usdClassTransferTypedData({ amountUsd: "500.0", time: c.action.nonce as number, mainnet: true });
    const sig = `${c.signature.r}${c.signature.s.slice(2)}${c.signature.v.toString(16)}` as `0x${string}`;
    expect((await recoverTypedDataAddress({ ...(typedData as never), signature: sig })).toLowerCase()).toBe(m.address.toLowerCase());
    expect(steps.find((s) => s.id.startsWith("spot:"))?.status).toBe("ok");
    expect(steps.find((s) => s.id.startsWith("hl:"))?.status).toBe("ok");
  });
  it("other spot coins and USDC in open spot orders are failed steps with the action", async () => {
    const w = await world();
    const deps = w.deps({ hlSpot: async () => [{ coin: "USDC", token: 0, total: "8.0", hold: "8.0" }, { coin: "PURR", token: 1, total: "62.5", hold: "0.0" }] });
    const steps = finals(await collect(exitAll(w.ms.slice(0, 1), opts({ deps }))));
    expect(steps.find((s) => s.id.startsWith("spothold:"))).toMatchObject({ status: "failed", detail: expect.stringContaining("8.0 USDC is held by open spot orders") });
    expect(steps.find((s) => s.id.startsWith("spotcoin:1:"))).toMatchObject({ status: "failed", detail: expect.stringContaining("62.5 PURR") });
    expect(w.log).not.toContain("hltoperp");
  });
  it("spot cannot be read: a failed step, and the dexes and main still run", async () => {
    const w = await world();
    const deps = w.deps({ hlSpot: async () => { throw new Error("venue unreachable"); } });
    const steps = finals(await collect(exitAll(w.ms.slice(0, 1), opts({ deps }))));
    expect(steps.find((s) => s.id.startsWith("spot:"))).toMatchObject({ status: "failed", detail: expect.stringContaining("could not be read") });
    expect(steps.find((s) => s.id.startsWith("hl:"))?.status).toBe("ok");
  });
  it("every dex perpDexs lists is read: a USDC dex is moved, a dex with another collateral is a failed step", async () => {
    const w = await world();
    const reads: string[] = [];
    const deps = w.deps({
      hlDexes: async () => ["xyz", "abcd", "flx", "mkts"],
      hlCollateral: async (dex: string) => (dex === "flx" ? 360 : 0),
      hlState: async (_a: Address, dex: string) => { reads.push(dex || "main"); return dex === "abcd" ? { withdrawable: "40.0", accountValue: "40.0" } : dex === "flx" ? { withdrawable: "30.0", accountValue: "30.0" } : dex ? { withdrawable: "0.0", accountValue: "0.0" } : { withdrawable: "12.5", accountValue: "12.5" }; },
    });
    const steps = finals(await collect(exitAll(w.ms.slice(0, 1), opts({ deps }))));
    expect(reads).toEqual(["xyz", "mkts", "abcd", "flx", "main"]);
    expect(w.log).toContain("hlsend:abcd");
    expect(w.log).not.toContain("hlsend:flx");
    expect(steps.find((s) => s.id.startsWith("move:flx"))).toMatchObject({ status: "failed", detail: expect.stringContaining("collateral token 360 (not USDC)") });
  });
  it("the dex list cannot be read: a failed step, and xyz and mkts are still read", async () => {
    const w = await world();
    const reads: string[] = [];
    const deps = w.deps({ hlDexes: async () => { throw new Error("venue unreachable"); }, hlState: async (_a: Address, dex: string) => { reads.push(dex || "main"); return { withdrawable: "0.0", accountValue: "0.0" }; } });
    const steps = finals(await collect(exitAll(w.ms.slice(0, 1), opts({ deps }))));
    expect(steps.find((s) => s.id.startsWith("dexes:"))?.status).toBe("failed");
    expect(reads).toEqual(["xyz", "mkts", "main"]);
  });
  it("answers that cannot be read throw (unknown, never empty); dex names from perpDexs are accepted for sendAsset", () => {
    expect(() => parseSpot({})).toThrow();
    expect(() => parseSpot({ balances: [{ coin: "USDC", token: 0, total: "x", hold: "0" }] })).toThrow();
    expect(() => parsePerpDexs({})).toThrow();
    expect(() => parsePerpDexs([null, { name: "a b" }])).toThrow();
    expect(parsePerpDexs([null, { name: "xyz" }, { name: "i<3fl" }])).toEqual(["xyz", "i<3fl"]);
    const a = "0x1111111111111111111111111111111111111111" as Address;
    expect(sendAssetTypedData({ master: a, sourceDex: "abcd", destinationDex: "", amountUsd: "1", time: 1, mainnet: true }).action.destination).toBe(a);
    expect(() => sendAssetTypedData({ master: a, sourceDex: 'x"y', destinationDex: "", amountUsd: "1", time: 1, mainnet: true })).toThrow();
  });
});

describe("P-I-02 HYPE at a vault is shown, never silently left", () => {
  it("5 HYPE at a vault: a failed step that says how it comes out", async () => {
    const w = await world();
    const deps = w.deps({ vaultHype: async () => 5n * 10n ** 18n });
    const steps = finals(await collect(exitAll(w.ms.slice(0, 1), opts({ deps }))));
    expect(steps.find((s) => s.id.startsWith("hype:"))).toMatchObject({ status: "failed", detail: expect.stringContaining("5 HYPE is in this vault") });
  });
  it("the balance cannot be read: a failed step", async () => {
    const w = await world();
    const deps = w.deps({ vaultHype: async () => { throw new Error("rpc down"); } });
    const steps = finals(await collect(exitAll(w.ms.slice(0, 1), opts({ deps }))));
    expect(steps.find((s) => s.id.startsWith("hype:"))?.detail).toContain("could not be read");
  });
});

describe("P-I-04 D49 copy: the about-24-hour line and the Hyperliquid leg", () => {
  for (const path of ["/exit", "/fund", "/"]) {
    it(`${path} says about 24 hours for the bridge and that Hyperliquid pays out on Arbitrum`, () => {
      const { container } = render(<MemoryRouter initialEntries={[path]}><App state={mocks.relayerDown} /></MemoryRouter>);
      const text = container.textContent ?? "";
      expect(text).toMatch(/canonical bridge[^.]*about 24 hours/);
      expect(text).toMatch(/Hyperliquid pays[^.]* on Arbitrum/);
    });
  }
  it("the exit page says spot and every dex are checked", () => {
    render(<MemoryRouter initialEntries={["/exit"]}><App state={mocks.relayerDown} /></MemoryRouter>);
    expect(screen.getByText(/your spot balance and every dex/)).toBeTruthy();
  });
});
