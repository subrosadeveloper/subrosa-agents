// Video run console errors: the relayer answered 400 "no agent to revoke" and the enclave 401 on reduce-only for
// accounts with no seat. The exit now leaves those two best-effort calls out when they could only be refused, and
// every withdrawal still runs in every case (the exit is never gated by them).
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import { exitAll } from "../../src/wiring/exit";
import { clear } from "../../src/wiring/session";
import { DEST, collect, finals, world } from "./exit.test-helpers";

const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const AGENT = "0x00000000000000000000000000000000000a9e17" as Address;
afterEach(() => { vi.restoreAllMocks(); clear(); });

describe("exit leaves out calls that could only be refused", () => {
  it("no agent and no HyperCore account on the vault: no revoke is sent, the withdrawal still is", async () => {
    const w = await world();
    const steps = finals(await collect(exitAll(w.ms, { destination: DEST, confirmedDestination: DEST, chainId: 31337, deps: w.deps({ vaultAgent: async () => ({ agent: ZERO, hlAccount: ZERO }) }) })));
    expect(w.log.filter((l) => l === "relay:revoke")).toEqual([]);
    expect(w.log.filter((l) => l === "relay:withdraw").length).toBe(2);
    const rv = steps.filter((s) => s.id.startsWith("revoke:"));
    expect(rv.map((s) => s.status)).toEqual(["skipped", "skipped"]);
    expect(rv[0].detail).toMatch(/no agent key/);
    expect(steps.filter((s) => s.id.startsWith("withdraw:")).every((s) => s.status === "ok")).toBe(true);
  });

  it("an agent, or only a HyperCore binding, on the vault: the revoke is sent", async () => {
    for (const v of [{ agent: AGENT, hlAccount: ZERO }, { agent: ZERO, hlAccount: AGENT }]) {
      const w = await world();
      await collect(exitAll(w.ms, { destination: DEST, confirmedDestination: DEST, chainId: 31337, deps: w.deps({ vaultAgent: async () => v }) }));
      expect(w.log.filter((l) => l === "relay:revoke").length).toBe(2);
      clear();
    }
  });

  it("the vault cannot be read: the revoke is sent as before", async () => {
    const w = await world();
    await collect(exitAll(w.ms, { destination: DEST, confirmedDestination: DEST, chainId: 31337, deps: w.deps({ vaultAgent: async () => { throw new Error("rpc down"); } }) }));
    expect(w.log.filter((l) => l === "relay:revoke").length).toBe(2);
    expect(w.log.filter((l) => l === "relay:withdraw").length).toBe(2);
  });

  it("the vault read never answers: after 5 s the revoke is sent and every withdrawal runs (the exit is not held up)", async () => {
    const w = await world();
    const never = () => new Promise<{ agent: Address; hlAccount: Address }>(() => {});
    const steps = finals(await collect(exitAll(w.ms, { destination: DEST, confirmedDestination: DEST, chainId: 31337, deps: w.deps({ vaultAgent: never }) })));
    expect(w.log.filter((l) => l === "relay:revoke").length).toBe(2);
    expect(steps.filter((s) => s.id.startsWith("revoke:")).map((s) => s.status)).toEqual(["ok", "ok"]);
    expect(steps.filter((s) => s.id.startsWith("withdraw:")).every((s) => s.status === "ok")).toBe(true);
  }, 20_000);

  it("DR-2: a cached no-seat still asks reduce-only (the seat may be made in another browser); its venue exit still runs", async () => {
    const w = await world();
    const seat = (m: { index: number }) => (m.index === 1 ? "none" as const : "unknown" as const);
    const steps = finals(await collect(exitAll(w.ms, { destination: DEST, confirmedDestination: DEST, chainId: 31337, deps: w.deps({ seat }) })));
    expect(w.log.filter((l) => l === "reduce").length).toBe(2);
    expect(steps.find((s) => s.id === `close:${w.ms[1].address}`)?.status).toBe("ok");
    expect(steps.find((s) => s.id === `close:${w.ms[0].address}`)?.status).toBe("ok");
    expect(w.log.filter((l) => l === "hl").length).toBe(2); // both accounts still withdraw from the venue
  });

  it("DR-2 control: a cached no-seat whose reduce-only is refused is shown as nothing to stop, and the exit goes on", async () => {
    const w = await world();
    const seat = (m: { index: number }) => (m.index === 1 ? "none" as const : "unknown" as const);
    const reduceOnly = async (m: { index: number }) => { w.log.push("reduce"); if (m.index === 1) throw new Error("unauthorized"); };
    const steps = finals(await collect(exitAll(w.ms, { destination: DEST, confirmedDestination: DEST, chainId: 31337, deps: w.deps({ seat, reduceOnly }) })));
    expect(w.log.filter((l) => l === "reduce").length).toBe(2);
    const c1 = steps.find((s) => s.id === `close:${w.ms[1].address}`)!;
    expect(c1.status).toBe("skipped"); expect(c1.detail).toMatch(/no agent seat/);
    expect(w.log.filter((l) => l === "hl").length).toBe(2);
  });

  it("the seat record cannot be read: reduce-only is asked as before", async () => {
    const w = await world();
    await collect(exitAll(w.ms, { destination: DEST, confirmedDestination: DEST, chainId: 31337, deps: w.deps({ seat: () => { throw new Error("storage"); } }) }));
    expect(w.log.filter((l) => l === "reduce").length).toBe(2);
  });
});
