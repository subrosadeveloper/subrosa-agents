// The Exit page, live: needs a typed and confirmed address; shows back the full address; offers self-submit after a failure.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { mocks } from "../../src/mocks";
import { ActionsContext, type Actions } from "../../src/wiring/actions";

const ADDR = "0x00000000000000000000000000000000000dead1";
function page(actions: Partial<Actions>) {
  return render(<MemoryRouter initialEntries={["/exit"]}><ActionsContext.Provider value={actions as Actions}><App state={{ ...mocks.relayerDown, region: "closed", killSwitch: true }} /></ActionsContext.Provider></MemoryRouter>);
}

describe("live Exit page", () => {
  it("is disabled until an address is typed, shown in full and confirmed", () => {
    page({ runExit: vi.fn(async () => {}) });
    const btn = screen.getByRole("button", { name: /Withdraw everything/ });
    expect(btn).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Send everything to this address/), { target: { value: ADDR } });
    expect(screen.getByLabelText("Destination address").textContent).toBe(ADDR);
    expect(btn).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(btn).toBeEnabled();
  });
  it("runs the exit with region closed, kill switch on and relayer down, and offers self-submit after a failed step", async () => {
    const runExit = vi.fn(async (o: { selfSubmit: boolean }, onStep: (s: any) => void) => {
      onStep({ id: "revoke:a", group: "vault", label: "Stop the agent", status: o.selfSubmit ? "ok" : "failed", canSelfSubmit: !o.selfSubmit, detail: "The relayer is not reachable." });
    });
    page({ runExit: runExit as never });
    fireEvent.change(screen.getByLabelText(/Send everything to this address/), { target: { value: ADDR } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /Withdraw everything/ }));
    const self = await screen.findByRole("button", { name: /Send it myself/ });
    expect(screen.getByText(/links that wallet/)).toBeTruthy();
    fireEvent.click(self);
    await waitFor(() => expect(runExit).toHaveBeenCalledTimes(2));
    expect(runExit.mock.calls[0][0]).toMatchObject({ destination: ADDR, confirmed: ADDR, selfSubmit: false });
    expect(runExit.mock.calls[1][0].selfSubmit).toBe(true);
  });
});
