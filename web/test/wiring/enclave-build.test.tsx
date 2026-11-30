// Spec B§4: users see the enclave build (the attested compose hash) before it can receive keys. The app reads it from
// the enclave's GET /v1/health and shows it on /statements (and Status can mount the same component).
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { EnclaveBuild } from "../../src/components/EnclaveBuild";
import { Statements } from "../../src/pages/Statements";
import { enclaveBuild } from "../../src/wiring/attestation";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
const HASH = "ab".repeat(32);

describe("B§4 enclave build hash", () => {
  it("reads the compose hash from the enclave health route and shows it on /statements", async () => {
    vi.stubEnv("VITE_ENCLAVE_URL", "http://enclave.test");
    const urls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u) => { urls.push(String(u)); return new Response(JSON.stringify({ ok: true, version: "1.4.0", composeHash: HASH, now: 1 })); });
    render(<MemoryRouter><Statements state={{ statements: [] } as never} /></MemoryRouter>);
    expect(await screen.findByText(HASH)).toBeInTheDocument();
    expect(screen.getByText(/Version 1\.4\.0/)).toBeInTheDocument();
    expect(urls).toEqual(["http://enclave.test/v1/health"]);
  });
  it("an unmeasured build is a warning; a dead or unset enclave is said plainly", async () => {
    vi.stubEnv("VITE_ENCLAVE_URL", "http://enclave.test");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, version: "dev", composeHash: "dev-unmeasured" })));
    render(<EnclaveBuild />);
    expect(await screen.findByText(/reports no measured build/)).toBeInTheDocument();
    cleanup();
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("down"));
    expect(await enclaveBuild()).toEqual({ kind: "down" });
    vi.unstubAllEnvs();
    vi.stubEnv("VITE_ENCLAVE_URL", "");
    expect(await enclaveBuild()).toEqual({ kind: "unset" });
  });
});
