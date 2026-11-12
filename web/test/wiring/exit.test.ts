// R5 R6 R7 R8
import { afterEach, describe, expect, it, vi } from "vitest";
import { clear } from "../../src/wiring/session";
import { exitAll } from "../../src/wiring/exit";
import { contractsFor, ChainMismatch } from "../../src/wiring/contracts";
import { openVault } from "../../src/wiring/vault";
import { _setClientForTests } from "../../src/wiring/factory";
import { collect, DEST, finals, world } from "./exit.test-helpers";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); _setClientForTests(null); });
const opts = (extra = {}) => ({ destination: DEST, confirmedDestination: DEST, ...extra });

describe("R5 exit.order", () => {
  it("revokes first, then withdraws, then venue steps, then key revokes", async () => {
    const w = await world();
    const steps = finals(await collect(exitAll(w.ms, opts({ deps: w.deps(), keyExpiries: [{ venue: "Arcus", expiresAtMs: 1_800_000_000_000 + 86_400_000 }] }))));
    const groupsInOrder = steps.map((s) => s.id.split(":")[0]);
    expect(groupsInOrder).toEqual(["revoke", "revoke", "withdraw", "withdraw", "close", "hl", "close", "hl", "keyrevoke"]);
    expect(w.log.filter((l) => l.startsWith("relay"))).toEqual(["relay:revoke", "relay:revoke", "relay:withdraw", "relay:withdraw"]);
    expect(steps.every((s) => s.status === "ok" || s.status === "skipped")).toBe(true);
  });
});

describe("R5 exit.partial-failure", () => {
  it("a failing revoke and a failing withdraw do not stop the later steps", async () => {
    const w = await world();
    let n = 0;
    const deps = w.deps({ relay: async (kind) => { n++; return n <= 1 || kind === "withdraw" && n === 3 ? { ok: false, code: "sim_revert", message: "x", selfSubmit: true } : { ok: true, id: "0x1", state: "mined" }; }, hlWithdraw: async () => { throw new Error("venue down"); } });
    const steps = finals(await collect(exitAll(w.ms, opts({ deps }))));
    expect(steps.filter((s) => s.status === "failed").length).toBe(4);
    expect(steps.some((s) => s.id.startsWith("withdraw") && s.status === "ok")).toBe(true);
    expect(steps.filter((s) => s.id.startsWith("hl")).length).toBe(2); // both venue steps still ran
  });
  it("a throwing vault lookup for one account does not hide the other account", async () => {
    const w = await world();
    const deps = w.deps({ vaultsOf: async (_c, o) => { if (o === w.ms[0].address) throw new Error("rpc"); return w.vaults[o]; } });
    const steps = finals(await collect(exitAll(w.ms, opts({ deps }))));
    expect(steps.some((s) => s.id.startsWith("lookup") && s.status === "failed")).toBe(true);
    expect(steps.some((s) => s.id.startsWith("revoke") && s.status === "ok")).toBe(true);
  });
});

describe("R6 exit.no-gates", () => {
  it("works with the enclave down, regions closed, statements down and an unset region URL", async () => {
    const w = await world();
    vi.unstubAllEnvs();
    vi.stubEnv("VITE_RELAYER_URL", "http://relayer.test");
    const f = vi.spyOn(globalThis, "fetch").mockImplementation(async (u) => {
      if (String(u).includes("relayer.test")) return new Response(JSON.stringify({ id: "0x1", state: "mined" }), { status: 202 });
      throw new Error("down");
    });
    const deps = w.deps({ relay: undefined, track: undefined, reduceOnly: undefined, hlWithdrawable: undefined });
    delete (deps as Record<string, unknown>).relay; delete (deps as Record<string, unknown>).track; delete (deps as Record<string, unknown>).reduceOnly; delete (deps as Record<string, unknown>).hlWithdrawable;
    const steps = finals(await collect(exitAll(w.ms, opts({ deps }))));
    expect(steps.filter((s) => s.id.startsWith("revoke") || s.id.startsWith("withdraw")).every((s) => s.status === "ok")).toBe(true);
    const urls = f.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes("region") || u.includes("statements"))).toBe(false);
  });
});

describe("R6 exit.self-submit", () => {
  it("offers self-submit when the relayer is down, and sends the same calls from the wallet when chosen", async () => {
    const w = await world();
    const down = w.deps({ relay: async () => ({ ok: false, code: "unreachable", message: "The relayer is not reachable.", selfSubmit: true }) });
    const first = finals(await collect(exitAll(w.ms, opts({ deps: down }))));
    expect(first.filter((s) => s.id.startsWith("revoke")).every((s) => s.status === "failed" && s.canSelfSubmit)).toBe(true);
    const relayed = vi.fn();
    const again = finals(await collect(exitAll(w.ms, opts({ selfSubmit: true, deps: w.deps({ relay: relayed }) }))));
    expect(relayed).not.toHaveBeenCalled();
    expect(w.log.filter((l) => l.startsWith("self:"))).toEqual(["self:revoke", "self:revoke", "self:withdraw", "self:withdraw"]);
    expect(again.filter((s) => s.id.startsWith("revoke") || s.id.startsWith("withdraw")).every((s) => s.status === "ok")).toBe(true);
  });
});

describe("R7 exit.destination", () => {
  it("refuses a missing, malformed or unconfirmed destination before any signature", async () => {
    const w = await world();
    const relay = vi.fn();
    const deps = w.deps({ relay });
    await expect(collect(exitAll(w.ms, { destination: "" as never, confirmedDestination: "", deps }))).rejects.toThrow(/address/);
    await expect(collect(exitAll(w.ms, { destination: DEST, confirmedDestination: "0x00000000000000000000000000000000000dead2", deps }))).rejects.toThrow(/confirmed/);
    expect(relay).not.toHaveBeenCalled();
  });
  it("withdraws to exactly the typed address, ignoring anything a server might offer", async () => {
    const w = await world();
    const seen: unknown[] = [];
    const deps = w.deps({ relay: async (kind, args) => { seen.push([kind, args.to]); return { ok: true, id: "0x1", state: "mined" }; } });
    await collect(exitAll(w.ms, opts({ deps })));
    expect(seen.filter((s) => (s as string[])[0] === "withdraw").every((s) => (s as string[])[1] === DEST)).toBe(true);
  });
});

describe("R8 contracts-source", () => {
  it("addresses come from the generated file; an unknown chain is an error", () => {
    expect(() => contractsFor(1)).toThrow(ChainMismatch);
    expect(contractsFor(31337).factory).toBe("0x5FC8d32690cc91D4c39d9d3abcBD16989F875707");
  });
  it("a chain mismatch blocks opens but exit only asks to switch", async () => {
    const w = await world(1);
    await expect(openVault(w.ms[0], ("0x" + "01".repeat(32)) as `0x${string}`, { agent: DEST, agentUntil: 1n, dayCapUsd6: 1n, maxTradeUsd6: 1n, maxSlippageBps: 1 })).rejects.toThrow(ChainMismatch);
    const steps = await collect(exitAll(w.ms, opts({ deps: w.deps() })));
    expect(steps).toHaveLength(1);
    expect(steps[0].status).toBe("failed");
    expect(steps[0].label).toMatch(/Switch your wallet/);
  });
});
