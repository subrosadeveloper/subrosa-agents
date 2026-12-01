// The plain-language mandate (Overview 34) and Plus custom mandates (Overview 149) on the Mandate page: the sentence
// is read by the enclave, the rules are shown, and only Confirm saves them; a custom mandate saves the rules picked,
// and the enclave's plan refusal is said in plain words.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { App } from "../src/App";
import { mocks } from "../src/mocks";
import { ActionsContext, type Actions } from "../src/wiring/actions";
import { ApiError } from "../src/wiring/auth";

const PREVIEW = { template: "quiet-dip", params: { watchlist: ["TSLA"], dipPct: 4, weeklyLimitUsd: 800, venue: "hl-tradexyz" },
  rules: ["Quiet dip on hl-tradexyz: buy TSLA in small pieces after a 4% dip, at most 800 USDC a week"], clamped: ["weeklyLimitUsd"], hash: "0x01" };
const fake = (o: Partial<Actions> = {}) => ({ previewMandate: vi.fn(async () => PREVIEW), saveMandate: vi.fn(async () => {}), ...o }) as unknown as Actions & { saveMandate: ReturnType<typeof vi.fn>; previewMandate: ReturnType<typeof vi.fn> };
const show = (act: Actions) => render(<ActionsContext.Provider value={act}><MemoryRouter initialEntries={["/mandate"]}><App state={mocks.relayerDown} /></MemoryRouter></ActionsContext.Provider>);
afterEach(() => { cleanup(); });

describe("Mandate page: in your own words", () => {
  it("reads the sentence, shows the rules and what was moved, and saves only on Confirm", async () => {
    const act = fake();
    show(act);
    fireEvent.change(screen.getByLabelText("Your mandate"), { target: { value: "buy TSLA quietly on a 4% dip" } });
    fireEvent.click(screen.getByRole("button", { name: "Read my sentence" }));
    await screen.findByText(PREVIEW.rules[0]);
    expect(act.previewMandate).toHaveBeenCalledWith("buy TSLA quietly on a 4% dip");
    expect(screen.getByText(/Moved to the nearest allowed value: weeklyLimitUsd/)).toBeTruthy();
    expect(act.saveMandate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm these rules" }));
    await waitFor(() => expect(act.saveMandate).toHaveBeenCalledWith("quiet-dip", PREVIEW.params));
  });
  it("no provider yet: says so in plain words", async () => {
    show(fake({ previewMandate: vi.fn(async () => { throw new ApiError(503, "llm_provider_unset"); }) }));
    fireEvent.change(screen.getByLabelText("Your mandate"), { target: { value: "hedge my stocks" } });
    fireEvent.click(screen.getByRole("button", { name: "Read my sentence" }));
    await screen.findByText("Reading a sentence is not switched on yet. Pick a template below.");
  });
});

describe("Mandate page: custom mandate", () => {
  it("saves the picked rules as one custom mandate; a Solo plan refusal reads as Plus only", async () => {
    const act = fake({ saveMandate: vi.fn(async () => { throw new ApiError(402, "plan_custom_mandate"); }) });
    show(act);
    const save = screen.getByRole("button", { name: "Save custom mandate" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getAllByRole("checkbox")[1]);
    fireEvent.click(save);
    await screen.findByText("Custom mandates come with the Plus plan.");
    const [template, params] = (act.saveMandate as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(template).toBe("custom");
    expect(params.rules.map((r: { template: string }) => r.template)).toEqual(["protect"]);
  });
});
