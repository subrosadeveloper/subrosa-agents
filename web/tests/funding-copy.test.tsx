import { describe, it, expect } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { App } from "../src/App";
import { mocks, renderAt } from "./util";

// The Fund, Home and Exit pages carry the Elysium funding path and the about 24 hour exit (D48, D49, D50).
const text = (path: string) => {
  const { container, unmount } = render(<MemoryRouter initialEntries={[path]}><App state={mocks.connected} /></MemoryRouter>);
  const t = container.textContent ?? "";
  unmount();
  return t;
};
const BANNED = /robinhood|usdg|arcus|lighter|chainlink|stock token|4663|46630|LI\.FI|7 days|anonymous|invisible|unhackable|\blive\b|mainnet|audited/i;

describe("R7 funding page", () => {
  it("never asks for or shows a key or the derive signature", () => {
    const { container } = renderAt("/fund", mocks.connected);
    const t = container.textContent!;
    expect(t).not.toMatch(/0x[0-9a-fA-F]{64}/);
    expect(t).not.toMatch(/seed phrase|recovery phrase|paste your (private )?key|enter your (private )?key/i);
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(container.querySelectorAll("input[type=text],input:not([type])").length).toBe(1); // the total only
  });
  it("labels the direct deposit mode with its trade-off", () => {
    const { container } = renderAt("/fund", mocks.connected);
    expect(container.textContent).toMatch(/Direct deposit \(less private\)/);
    expect(container.textContent).toMatch(/linked on chain/);
    fireEvent.click(screen.getByLabelText(/less private direct deposit/));
    expect(screen.getByRole("note")).toHaveTextContent(/Less private: direct deposit/);
    expect(screen.getByRole("note")).toHaveTextContent(/links the two addresses publicly/);
  });
  it("Fund: USDC on Elysium via HyperEVM to the fresh account, Hyperliquid margin funded directly, HYPE gas from the relayer", () => {
    const t = text("/fund");
    expect(t).toMatch(/USDC on Elysium/);
    expect(t).toMatch(/from HyperEVM to Elysium over the canonical bridge/);
    expect(t).toMatch(/fresh strategy account address/);
    expect(t).toMatch(/standard HyperEVM to Hyperliquid deposit/);
    expect(t).toMatch(/The vault does not move margin for you/);
    expect(t).toMatch(/paid in HYPE\. Our relayer pays it/);
    expect(t).toMatch(/about 24 hours/);
  });
  it("Fund: the Railgun route is a guide only and the app never touches Railgun (D50)", () => {
    const t = text("/fund");
    expect(t).toMatch(/Railgun on Arbitrum/);
    expect(t).toMatch(/this app never connects to Railgun/);
    render(<MemoryRouter initialEntries={["/fund"]}><App state={mocks.connected} /></MemoryRouter>);
    expect(screen.queryAllByRole("link").filter((a) => /railgun/i.test(a.getAttribute("href") ?? ""))).toEqual([]);
  });
  it.each(["/", "/fund", "/exit", "/agents", "/status"])("%s: no retired chain, venue or banned word", (path) => {
    expect(text(path)).not.toMatch(BANNED);
  });
  it("/mandate: no retired chain or venue in this page's own words", () => {
    // the template sentences come from the sdk brand config (lane P2 retargets its "Stock Token" wording)
    expect(text("/mandate")).not.toMatch(/robinhood|usdg|arcus|lighter|chainlink|4663|46630/i);
  });
  it.each(["/", "/exit", "/fund"])("%s: says plainly that Elysium to HyperEVM takes about 24 hours", (path) => {
    expect(text(path)).toMatch(/back from Elysium to HyperEVM over the canonical bridge.{0,40}about 24 hours/);
  });
  it("Agents: the key cannot withdraw or send funds out, and nothing broader (D51)", () => {
    const t = text("/agents");
    expect(t).toMatch(/Withdraw or send funds out of your account/);
    expect(t).not.toMatch(/transfer anything/);
  });
});
