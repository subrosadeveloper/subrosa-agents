// Spec B§10 (restored by D77): the app asks the region service before agent setup and deposits, and a refusal reads as
// a plain sentence (the site's region line), never "error (403)". Exit, statements and status are never asked.
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mocks, renderAt } from "../../tests/util";
import { enclaveCall } from "../../src/wiring/auth";
import { relay } from "../../src/wiring/relayer";
import { REGION_REFUSAL, checkRegion } from "../../src/wiring/region";
import { errorText } from "../../src/wiring/actions";
import { clear, currentMasters, derive } from "../../src/wiring/session";
import { setup } from "./helpers";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); });
const closed = () => new Response(JSON.stringify({ allowed: false, listVersion: "2026-11" }), { status: 403 });

describe("B§10 region gate in the app", () => {
  it("asks GET /v1/region on the agent setup and deposit pages and shows the plain refusal when closed", async () => {
    vi.stubEnv("VITE_REGION_URL", "http://region.test/");
    const urls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u) => { urls.push(String(u)); return /region\.test/.test(String(u)) ? closed() : new Response("{}"); });
    for (const route of ["/agents", "/accounts", "/fund", "/mandate"]) {
      renderAt(route, mocks.connected);
      expect(await screen.findByText(REGION_REFUSAL)).toBeInTheDocument();
      cleanup();
    }
    expect(urls.filter((u) => u === "http://region.test/v1/region")).toHaveLength(4);
  });
  it("never asks it on /exit, /statements or /status, and shows nothing when open", async () => {
    vi.stubEnv("VITE_REGION_URL", "http://region.test");
    const urls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u) => { urls.push(String(u)); return new Response(JSON.stringify({ allowed: true })); });
    for (const route of ["/exit", "/statements", "/status"]) { renderAt(route, mocks.connected); cleanup(); }
    expect(urls.some((u) => /region/.test(u))).toBe(false);
    renderAt("/agents", mocks.connected);
    await waitFor(() => expect(urls).toContain("http://region.test/v1/region"));
    expect(screen.queryByText(REGION_REFUSAL)).toBeNull();
    expect(await checkRegion()).toBe("open");
  });
  it("a 403 {allowed:false} from the enclave or the relayer reads as the region sentence", async () => {
    setup();
    await derive();
    vi.stubEnv("VITE_ENCLAVE_URL", "http://enclave.test");
    vi.stubEnv("VITE_RELAYER_URL", "http://relayer.test");
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => closed());
    const e = await enclaveCall(currentMasters()[0], "POST", `/v1/masters/${currentMasters()[0].address.toLowerCase()}/mandate`, {}).catch((x) => x);
    expect(errorText(e)).toBe(REGION_REFUSAL);
    expect(errorText(e)).not.toMatch(/403|error/);
    const r = await relay("open", {}, "0x00");
    expect(r).toMatchObject({ ok: false, code: "region", message: REGION_REFUSAL });
  });
});
