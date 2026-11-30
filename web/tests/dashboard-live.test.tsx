// The portfolio view shows only venue numbers and the user's own account: no fixed quote, demo balance or generated
// chart. fetch is mocked throughout (tests run offline).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const session = vi.hoisted(() => ({ masters: [] as { index: number; address: string }[] }));
vi.mock("../src/wiring/session", () => ({
  currentMasters: () => session.masters,
  sessionVersion: () => session.masters.length,
  subscribeSession: () => () => {},
}));

import { Dashboard } from "../src/pages/Dashboard";
import { allStrings } from "./util";

const USER = "0x00000000000000000000000000000000000000a1";
const FIXED = ["234.52", "231.10", "182.18", "184.44", "356.90", "348.72", "6124.3", "6,124.30", "6098.8", "198.44", "712.33", "141.22", "1600", "1,600"];

type Body = { type: string; dex?: string; user?: string; req?: { coin: string } };
function venue(answer: (b: Body) => unknown) {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    const b = JSON.parse(String(init?.body)) as Body;
    const j = answer(b);
    if (j === undefined) return new Response("{}", { status: 500 });
    return new Response(JSON.stringify(j), { status: 200, headers: { "content-type": "application/json" } });
  });
}
const view = () => render(<MemoryRouter><Dashboard /></MemoryRouter>);

beforeEach(() => { session.masters = []; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("portfolio view with no live data", () => {
  it("shows no hard-coded quote, demo balance or agent status", async () => {
    const f = vi.fn(async () => { throw new TypeError("offline"); });
    vi.stubGlobal("fetch", f);
    const { container } = view();
    await waitFor(() => expect(f).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText("No quote", { selector: ".quote-line b" })).toBeInTheDocument());
    const text = allStrings(container);
    for (const n of FIXED) expect(text, n).not.toContain(n);
    expect(container.querySelector(".balance-total")?.textContent).toBe("$0.00");
    expect(text).not.toMatch(/Active/);
    expect(container.querySelectorAll(".asset-card, .asset-row")).toHaveLength(0);
    expect(container.querySelectorAll(".main-chart path")).toHaveLength(0);
  });
});

describe("portfolio view with venue answers", () => {
  it("draws the mocked candles and quotes; an unlisted market has no price", async () => {
    vi.stubGlobal("fetch", venue((b) => {
      if (b.type === "metaAndAssetCtxs") return [{ universe: [{ name: "xyz:AAPL" }, { name: "xyz:NVDA" }] }, [{ midPx: "300.10", prevDayPx: "290.0" }, { midPx: "120.5", prevDayPx: "125.0" }]];
      if (b.type === "candleSnapshot" && b.req?.coin === "xyz:AAPL") return [{ t: 1, c: "300.0" }, { t: 2, c: "310.0" }, { t: 3, c: "305.0" }];
      if (b.type === "candleSnapshot") return [];
      return undefined;
    }));
    const { container } = view();
    await waitFor(() => expect(container.querySelector(".quote-line b")?.textContent).toBe("$300.10"));
    await waitFor(() => expect(container.querySelectorAll(".main-chart path")).toHaveLength(2));
    const axis = [...container.querySelectorAll(".chart-axis span")].map((s) => s.textContent);
    expect(axis).toEqual(["310.00", "305.00", "300.00"]);
    const line = container.querySelectorAll(".main-chart path")[1].getAttribute("d")!;
    expect(line.split(/[ML]/).filter((s) => s.trim())).toHaveLength(3);
    // AAPL +3.48%, NVDA -3.60%; SP500 and the rest are not in the answer
    const rows = [...container.querySelectorAll(".perform-list button")].map((b) => b.textContent);
    expect(rows[0]).toBe("AAPL+3.48%");
    expect(rows[1]).toBe("NVDA-3.60%");
    expect(rows).toContain("SP500No quote");
  });

  it("shows the unlocked account's own balance, positions and agent key", async () => {
    session.masters = [{ index: 0, address: USER }];
    vi.stubGlobal("fetch", venue((b) => {
      if (b.type === "metaAndAssetCtxs") return [{ universe: [{ name: "xyz:TSLA" }] }, [{ midPx: "400.0", prevDayPx: "380.0" }]];
      if (b.type === "candleSnapshot") return [];
      if (b.type === "clearinghouseState" && b.dex === "xyz") return { marginSummary: { accountValue: "150.0" }, withdrawable: "70.0", assetPositions: [{ position: { coin: "xyz:TSLA", szi: "0.5", positionValue: "200.0" } }] };
      if (b.type === "clearinghouseState") return { marginSummary: { accountValue: "20.0" }, withdrawable: "20.0", assetPositions: [] };
      if (b.type === "spotClearinghouseState") return { balances: [{ coin: "USDC", total: "10.0" }] };
      if (b.type === "extraAgents") return [{ name: "subrosa", address: "0x01", validUntil: Date.now() + 86_400_000 }];
      return undefined;
    }));
    const { container } = view();
    await waitFor(() => expect(container.querySelector(".balance-total")?.textContent).toBe("$180.00"));
    const dd = [...container.querySelectorAll(".balance-section dd")].map((d) => d.textContent);
    expect(dd).toEqual(["$200.00", "$100.00 USDC", "Active ●"]);
    expect(container.querySelectorAll(".asset-row")).toHaveLength(1);
    expect(container.querySelector(".asset-row")?.textContent).toContain("Tesla");
    expect(container.querySelector(".asset-row")?.textContent).toContain("100.0%");
  });
});

describe("vault USDC counts toward the balance", () => {
  it("sums only USDC across the user's vaults", async () => {
    const { vaultUsdc } = await import("../src/pages/Dashboard");
    expect(vaultUsdc(undefined)).toBe(0);
    expect(vaultUsdc({ accounts: [
      { index: 0, label: "Account 1", master: "0x1", vault: "0x2", balances: [{ token: "USDC", amount: "12.5" }, { token: "PAXG", amount: "3" }] },
      { index: 1, label: "Account 2", master: "0x3", vault: "0x4", balances: [{ token: "USDC", amount: "7.5" }] },
    ] })).toBe(20);
  });
});
