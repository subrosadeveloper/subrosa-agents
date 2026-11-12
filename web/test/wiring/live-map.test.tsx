// Todo 29 (web flow gaps found while recording the demo videos): the pure mapping from service and chain reads to the
// page state, and the pages that render it.
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { mocks } from "../../src/mocks";
import { ActionsContext, type Actions } from "../../src/wiring/actions";
import { keysFromStatus } from "../../src/wiring/live-map";

const DAY = 86_400_000, NOW = mocks.connected.nowMs;

function page(path: string, state = mocks.connected, actions: Partial<Actions> = {}) {
  render(<MemoryRouter initialEntries={[path]}><ActionsContext.Provider value={actions as Actions}><App state={state} /></ActionsContext.Provider></MemoryRouter>);
}
const card = (name: string) => screen.getByRole("heading", { name }).closest("article")!;

describe("todo 29 gap 1: a new agent key appears", () => {
  it("maps every key in status.keys: a fresh active key with its expiry, a requested key as pending, no rhc-spot", () => {
    const keys = keysFromStatus(0, [
      { venue: "hl-tradexyz", state: "active", validUntilMs: NOW + 30 * DAY, expiresSoon: false },
      { venue: "arcus", state: "pending", validUntilMs: NOW + 30 * DAY, expiresSoon: false },
      { venue: "rhc-spot", state: "pending", validUntilMs: null, expiresSoon: false },
    ]);
    expect(keys).toEqual([
      expect.objectContaining({ venue: "Hyperliquid (trade.xyz)", status: "active", expiresAtMs: NOW + 30 * DAY, expiresSoon: false }),
      expect.objectContaining({ venue: "Arcus", status: "pending" }),
    ]);
  });
  it("the Agents page shows a fresh key's expiry, offers a requested key for approval, and a renewal near expiry", () => {
    const keys = keysFromStatus(0, [
      { venue: "hl-tradexyz", state: "active", validUntilMs: NOW + 30 * DAY, expiresSoon: false },
      { venue: "arcus", state: "pending", validUntilMs: NOW + 30 * DAY, expiresSoon: false },
    ]);
    page("/agents", { ...mocks.connected, keys });
    expect(card("Hyperliquid (trade.xyz)").textContent).toMatch(/Expiry:/);
    expect(card("Hyperliquid (trade.xyz)").querySelector("button")).toBeNull();
    expect(card("Arcus").textContent).toMatch(/Approve key/);
  });
  it("a key within the warning window is offered for renewal", () => {
    const keys = keysFromStatus(0, [{ venue: "hl-tradexyz", state: "active", validUntilMs: NOW + DAY, expiresSoon: true }]);
    const approve = vi.fn(async () => {});
    page("/agents", { ...mocks.connected, region: "open", keys }, { approve });
    fireEvent.click(screen.getByRole("button", { name: "Approve a new key" }));
    expect(approve).toHaveBeenCalledWith("hl", 0);
  });
});
