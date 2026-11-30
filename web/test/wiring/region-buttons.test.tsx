// Spec B§10: in a closed region the agent approve and vault setup buttons are disabled, not only noted.
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mocks, renderAt } from "../../tests/util";
import { REGION_REFUSAL } from "../../src/wiring/region";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
const answer = (allowed: boolean) => async (u: RequestInfo | URL) =>
  /region\.test/.test(String(u)) ? new Response(JSON.stringify({ allowed, listVersion: "2026-11" }), { status: allowed ? 200 : 403 }) : new Response("{}");

describe("B§10 closed region disables setup buttons", () => {
  it("disables Approve on /agents and Open on /accounts when closed", async () => {
    vi.stubEnv("VITE_REGION_URL", "http://region.test");
    vi.spyOn(globalThis, "fetch").mockImplementation(answer(false));
    renderAt("/agents", mocks.noKeys);
    await screen.findAllByText(REGION_REFUSAL);
    await waitFor(() => { for (const b of screen.getAllByRole("button", { name: /Approve/ })) expect(b).toBeDisabled(); });
    cleanup();
    renderAt("/accounts", mocks.connected);
    await screen.findAllByText(REGION_REFUSAL);
    await waitFor(() => { for (const b of screen.queryAllByRole("button", { name: /^Open / })) expect(b).toBeDisabled(); });
  });
  it("keeps Approve enabled when open", async () => {
    vi.stubEnv("VITE_REGION_URL", "http://region.test");
    vi.spyOn(globalThis, "fetch").mockImplementation(answer(true));
    renderAt("/agents", mocks.noKeys);
    await waitFor(() => { const b = screen.getAllByRole("button", { name: /Approve/ }); expect(b.length).toBeGreaterThan(0); });
    for (const b of screen.getAllByRole("button", { name: /Approve/ })) expect(b).not.toBeDisabled();
  });
});
