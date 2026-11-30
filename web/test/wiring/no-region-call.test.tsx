// The live refresh asks no region service and the app state has no region field: the region answer is asked only by
// the agent setup and deposit pages (components/RegionCheck.tsx, spec B10 restored by D77).
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveProvider } from "../../src/wiring/live";
import { clear } from "../../src/wiring/session";
import { setWallet } from "../../src/wiring/wallet";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); setWallet(null); });

describe("D67 live wiring has no region gate", () => {
  it("refresh calls no region URL and exposes no region state", async () => {
    vi.stubEnv("VITE_RELAYER_URL", "http://relayer.test");
    const urls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u) => { urls.push(String(u)); throw new Error("down"); });
    render(<LiveProvider render={(s) => <p data-testid="s">{`${"region" in s}|${s.relayer}`}</p>} />);
    await waitFor(() => expect(screen.getByTestId("s").textContent).toBe("false|down"));
    expect(urls.some((u) => /region/i.test(u))).toBe(false);
  });
});
