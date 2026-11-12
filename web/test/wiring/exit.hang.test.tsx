// r2-r2_web_exit-02: a hanging or unreachable relayer never holds the web exit. Every relayer call has a timeout, any
// relayer failure stops later steps from waiting on it again, and "send it myself" is offered up front and stays
// usable during a run.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { mocks } from "../../src/mocks";
import { ActionsContext, type Actions } from "../../src/wiring/actions";
import { clear } from "../../src/wiring/session";
import { exitAll } from "../../src/wiring/exit";
import { collect, DEST, finals, world } from "./exit.test-helpers";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); });
const never = <T,>() => new Promise<T>(() => {});
const chainSteps = (s: { id: string }[]) => s.filter((x) => x.id.startsWith("revoke") || x.id.startsWith("withdraw"));
const opts = (deps: object) => ({ destination: DEST, confirmedDestination: DEST, deps, relayTimeoutMs: 50 });

describe("r2 web_exit-02 a hanging relayer never holds the exit", () => {
  it("a relay call that never answers: every step fails fast with self-submit, the relayer is tried once", async () => {
    const w = await world();
    const relay = vi.fn(() => never<never>());
    const t0 = Date.now();
    const steps = chainSteps(finals(await collect(exitAll(w.ms, opts(w.deps({ relay }))))));
    expect(Date.now() - t0).toBeLessThan(3_000);
    expect(steps.length).toBe(4);
    for (const s of steps) { expect(s.status).toBe("failed"); expect(s.canSelfSubmit).toBe(true); }
    expect(relay).toHaveBeenCalledTimes(1);
  });
  it("an unreachable relayer is tried once, not once per step", async () => {
    const w = await world();
    const relay = vi.fn(async () => ({ ok: false, code: "unreachable", message: "The relayer is not reachable.", selfSubmit: true }));
    const steps = chainSteps(finals(await collect(exitAll(w.ms, opts(w.deps({ relay }))))));
    expect(steps.every((s) => s.status === "failed" && s.canSelfSubmit)).toBe(true);
    expect(relay).toHaveBeenCalledTimes(1);
  });
  it("a track call that never answers is cut off and not repeated", async () => {
    const w = await world();
    const track = vi.fn(() => never<never>());
    const deps = w.deps({ relay: async () => ({ ok: true, id: "j", state: "queued" }), track });
    const steps = chainSteps(finals(await collect(exitAll(w.ms, opts(deps)))));
    expect(steps.every((s) => s.status === "failed" && s.canSelfSubmit)).toBe(true);
    expect(track).toHaveBeenCalledTimes(1);
  });
  it("the relayer client gives up on a fetch that never answers, and on a body that never ends", async () => {
    vi.stubEnv("VITE_RELAYER_URL", "http://relayer.test");
    const { relay, track } = await import("../../src/wiring/relayer");
    vi.spyOn(globalThis, "fetch").mockImplementation(() => never<Response>());
    expect(await relay("withdraw", {}, "0x00", { timeoutMs: 50 })).toMatchObject({ ok: false, selfSubmit: true });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(new ReadableStream({ start() {} }), { status: 200 }));
    expect(await relay("withdraw", {}, "0x00", { timeoutMs: 50 })).toMatchObject({ ok: false, selfSubmit: true });
    expect(await track("j", { tries: 3, delayMs: 1, timeoutMs: 50 })).toMatchObject({ ok: false, selfSubmit: true });
  });
});

const ADDR = "0x00000000000000000000000000000000000dead1";
function page(actions: Partial<Actions>, relayer: "up" | "down" = "up") {
  return render(<MemoryRouter initialEntries={["/exit"]}><ActionsContext.Provider value={actions as Actions}><App state={{ ...mocks.relayerDown, relayer, region: "closed", killSwitch: true }} /></ActionsContext.Provider></MemoryRouter>);
}
const confirm = () => {
  fireEvent.change(screen.getByLabelText(/Send everything to this address/), { target: { value: ADDR } });
  fireEvent.click(screen.getByRole("checkbox"));
};

describe("r2 web_exit-02 the Exit page offers 'send it myself' up front", () => {
  it("the self-submit button is there before any run, and works while a relayer run hangs", async () => {
    const runExit = vi.fn((o: { selfSubmit: boolean }) => (o.selfSubmit ? Promise.resolve() : never<void>()));
    page({ runExit: runExit as never });
    confirm();
    const self = screen.getByRole("button", { name: /Send it myself/ });
    expect(screen.getByText(/links that wallet/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Withdraw everything/ }));
    await waitFor(() => expect(runExit).toHaveBeenCalledTimes(1));
    expect(self).toBeEnabled();
    fireEvent.click(self);
    await waitFor(() => expect(runExit).toHaveBeenCalledTimes(2));
    expect(runExit.mock.calls[1][0].selfSubmit).toBe(true);
  });
  it("with the relayer down the page says so and points at sending it yourself", () => {
    page({ runExit: vi.fn(async () => {}) as never }, "down");
    expect(screen.getByText(/relayer is not answering/i)).toBeTruthy();
  });
});
