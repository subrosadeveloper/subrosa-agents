// RC22 (r1-web_exit-04): when the relayer accepts an exit but never mines it, "send it myself" is offered.
import { afterEach, describe, expect, it, vi } from "vitest";
import { clear } from "../../src/wiring/session";
import { exitAll } from "../../src/wiring/exit";
import { collect, DEST, finals, world } from "./exit.test-helpers";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); });
const opts = (deps: object) => ({ destination: DEST, confirmedDestination: DEST, deps });
const chainSteps = (s: { id: string }[]) => s.filter((x) => x.id.startsWith("revoke") || x.id.startsWith("withdraw"));

describe("RC22 exit.accepted-never-mined", () => {
  for (const hint of [true, false, undefined]) {
    it(`a 202 that times out offers self-submit (relay hint ${hint})`, async () => {
      const w = await world();
      const deps = w.deps({
        relay: async () => ({ ok: true, id: "job1", state: "queued", selfSubmit: hint }),
        track: vi.fn(async () => ({ ok: false, id: "job1", code: "timeout", message: "Still waiting." })),
      });
      const steps = chainSteps(finals(await collect(exitAll(w.ms, opts(deps)))));
      expect(steps.length).toBe(4);
      for (const s of steps) { expect(s.status).toBe("failed"); expect(s.canSelfSubmit).toBe(true); }
      expect(deps.track).toHaveBeenCalledTimes(1); // a stalled relayer is waited on once, not once per step
    });
  }
  it("a queued job the relayer later marks failed also offers self-submit", async () => {
    const w = await world();
    const deps = w.deps({
      relay: async () => ({ ok: true, id: "job1", state: "queued", selfSubmit: true }),
      track: async () => ({ ok: false, id: "job1", state: "failed", code: "rpc_down", message: "x" }),
    });
    const steps = chainSteps(finals(await collect(exitAll(w.ms, opts(deps)))));
    expect(steps.every((s) => s.status === "failed" && s.canSelfSubmit === true)).toBe(true);
  });
  it("the relayer client's own timeout result says self-submit", async () => {
    vi.stubEnv("VITE_RELAYER_URL", "http://relayer.test");
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ state: "queued" }), { status: 200 }));
    const { track } = await import("../../src/wiring/relayer");
    const r = await track("job1", { tries: 2, delayMs: 1 });
    expect(r.ok).toBe(false);
    expect(r.selfSubmit).toBe(true);
  });
});
