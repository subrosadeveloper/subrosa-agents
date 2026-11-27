// Mandate page pickers fed from the brand config markets and the Hyperliquid listings (D46).
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { mocks } from "../../src/mocks";
import { ActionsContext, type Actions } from "../../src/wiring/actions";
import { brand } from "../../src/sdk";
import { indexMarkets, lists, refusal, stockMarkets, venuesFor } from "../../src/markets";

afterEach(() => vi.unstubAllEnvs());
function page(network: "mainnet" | "testnet") {
  vi.stubEnv("VITE_HL_NETWORK", network);
  const saveMandate = vi.fn(async () => {});
  render(<MemoryRouter initialEntries={["/mandate"]}><ActionsContext.Provider value={{ saveMandate } as unknown as Actions}><App state={mocks.connected} /></ActionsContext.Provider></MemoryRouter>);
  return saveMandate;
}
const options = (label: RegExp) => Array.from((screen.getByLabelText(label) as HTMLSelectElement).options).map((o) => o.value);

describe("markets mapping", () => {
  it("pickers list exactly the brand config markets", () => {
    expect(indexMarkets()).toEqual(brand.policy.markets.filter((m) => ["SPX", "NDX"].includes(m)));
    expect(stockMarkets().length).toBe(7);
    for (const m of [...indexMarkets(), ...stockMarkets()]) expect(brand.policy.markets).toContain(m);
  });
  it("D46: one venue, Hyperliquid (trade.xyz); HL testnet has no SPX; arcus is not a venue", () => {
    expect(lists("mainnet", "hl-tradexyz", "SPX")).toBe(true);
    expect(lists("mainnet", "hl-tradexyz", "NDX")).toBe(true);
    expect(lists("testnet", "hl-tradexyz", "SPX")).toBe(false);
    expect(lists("mainnet", "arcus" as never, "SPX")).toBe(false);
    expect(venuesFor("mainnet", "SPX")).toEqual(["hl-tradexyz"]);
    expect(venuesFor("testnet", "SPX")).toEqual([]);
    expect(refusal("testnet", "hl-tradexyz", "SPX")).toMatch(/no S&P 500 hedge\. Pick Nasdaq 100\.$/);
    expect(refusal("testnet", "hl-tradexyz", "SPX")).not.toMatch(/Arcus/);
    expect(refusal("testnet", "hl-tradexyz", "XAU")).toMatch(/not listed/);
  });
});

describe("Mandate page, weekend hedge", () => {
  it("saves the picked index and venue", async () => {
    const save = page("mainnet");
    expect(options(/Index to hedge with/)).toEqual(["SPX", "NDX"]);
    fireEvent.change(screen.getByLabelText(/Index to hedge with/), { target: { value: "NDX" } });
    expect(document.getElementById("hedge-venue")).toHaveTextContent("Venue: Hyperliquid (trade.xyz)");
    expect(document.querySelector("select#hedge-venue")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Save Weekend hedge/ }));
    await waitFor(() => expect(save).toHaveBeenCalledWith("weekend-hedge", { hedgeRatio: 0.5, index: "NDX", venue: "hl-tradexyz" }));
  });
  it("on Hyperliquid testnet SPX is refused with a clear message and cannot be saved", () => {
    const save = page("testnet");
    expect(screen.getByRole("alert")).toHaveTextContent(/Hyperliquid testnet has no S&P 500 hedge/);
    expect(screen.getByRole("button", { name: /Save Weekend hedge/ })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Index to hedge with/), { target: { value: "NDX" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: /Save Weekend hedge/ })).toBeEnabled();
    expect(save).not.toHaveBeenCalled();
  });
});

describe("Mandate page, protect", () => {
  it("offers the brand stocks and saves the picked one", async () => {
    const save = page("mainnet");
    expect(options(/Stock to protect/)).toEqual(stockMarkets());
    fireEvent.change(screen.getByLabelText(/Stock to protect/), { target: { value: "NVDA" } });
    fireEvent.click(screen.getByRole("button", { name: /Save Protect/ }));
    await waitFor(() => expect(save).toHaveBeenCalledWith("protect", { dropPct: 10, coverRatio: 0.5, stocks: ["NVDA"] }));
  });
});

describe("Mandate page, quiet dip", () => {
  it("saves the picked stock on Hyperliquid", async () => {
    const save = page("mainnet");
    expect(options(/Stock to watch/)).toEqual(stockMarkets());
    fireEvent.change(screen.getByLabelText(/Stock to watch/), { target: { value: "AAPL" } });
    fireEvent.click(screen.getByRole("button", { name: /Save Quiet dip/i }));
    await waitFor(() => expect(save).toHaveBeenCalledWith("quiet-dip", { watchlist: ["AAPL"], dipPct: 8, weeklyLimitUsd: 500, venue: "hl-tradexyz" }));
  });
});
