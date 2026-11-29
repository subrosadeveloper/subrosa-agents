// The dashboard data rule: with no wallet the zip's preview renders as shipped; once a wallet is connected no preview
// number is shown (only the user's data or an empty state). Also: no region notice, and the exit is reachable and
// usable with the relayer down.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setWallet } from "../../src/wiring/wallet";
import { clear } from "../../src/wiring/session";
import { setup } from "../wiring/helpers";

vi.mock("@/components/dashboard-primer/DashboardPrimer", () => ({ DashboardPrimer: () => null }));
vi.mock("../../src/app/dashboard/market-chart", () => ({ MarketChart: () => null, Spark: () => null }));
vi.mock("@/lib/markets/hyperliquid", async (orig) => {
  const real = await orig<typeof import("../../src/lib/markets/hyperliquid")>();
  const quote = Object.fromEntries(real.MARKETS.map((m) => [m.symbol, { mid: 100, previousClose: 100, updatedAt: 0 }]));
  return { ...real, useMarketData: () => ({ quote, history: [], indexHistory: [], sparks: {}, status: "live", historyStatus: "ready" }) };
});

import { DashboardApp } from "../../src/app/dashboard/screen";

// Values only the preview has: available 1,600, the AAPL mock holding at mid 100 (25.68 units), the default limits,
// a stored activity row and the stored mandate.
const PREVIEW = ["$1,600.00", "$2,568.00", "$10,000.00", "$2,500.00", "Preview activity row"];
const seed = () => localStorage.setItem("subrosa-dashboard-v1", JSON.stringify({ activity: [{ id: 1, description: "Preview activity row", date: "Nov 1" }] }));

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); setWallet(null); localStorage.clear(); });

const pageText = () => document.body.textContent ?? "";
const go = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("dashboard with no wallet", () => {
  it("shows the zip preview, and the account button connects", async () => {
    seed();
    render(<DashboardApp />);
    await waitFor(() => expect(pageText()).toContain("$1,600.00"));
    expect(pageText()).toContain("$2,568.00");
    expect(screen.getByRole("button", { name: "Connect wallet" })).toBeInTheDocument();
    go("Agent");
    expect(pageText()).toContain("$10,000.00");
    go("Activity");
    expect(pageText()).toContain("Preview activity row");
  });
});

describe("dashboard with a wallet connected", () => {
  it("renders no preview value on any page", async () => {
    seed();
    setup();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => { throw new Error("down"); });
    render(<DashboardApp />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Account menu" })).toBeInTheDocument());
    for (const page of ["Portfolio", "Agent", "Activity", "Overview"]) {
      go(page);
      for (const v of PREVIEW) expect(pageText(), `${page} shows ${v}`).not.toContain(v);
    }
    go("Agent");
    expect(pageText()).toContain("Not set");
    expect(pageText()).not.toMatch(/Quiet dip-buying/);
    go("Portfolio");
    expect(pageText()).toContain("No positions yet.");
  });

  it("shows no region notice, and the exit runs with the relayer down", async () => {
    setup();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => { throw new Error("down"); });
    render(<DashboardApp />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Account menu" })).toBeInTheDocument());
    go("Agent");
    await act(async () => go("Revoke and withdraw"));
    expect(pageText()).not.toMatch(/region|country|jurisdiction/i);
    const input = screen.getByLabelText("Destination address");
    fireEvent.change(input, { target: { value: "0x" + "12".repeat(20) } });
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("button", { name: "Withdraw everything and revoke" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Send it myself from my wallet" })).toBeEnabled();
  });
});
