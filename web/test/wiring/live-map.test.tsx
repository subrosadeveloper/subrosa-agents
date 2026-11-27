// Todo 29 (web flow gaps found while recording the demo videos): the pure mapping from service and chain reads to the
// page state, and the pages that render it.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { mocks } from "../../src/mocks";
import { ActionsContext, type Actions } from "../../src/wiring/actions";
import { keysFromStatus, serviceStateOf, statementRows, SERVICE_COPY } from "../../src/wiring/live-map";

const DAY = 86_400_000, NOW = mocks.connected.nowMs;

function page(path: string, state = mocks.connected, actions: Partial<Actions> = {}) {
  render(<MemoryRouter initialEntries={[path]}><ActionsContext.Provider value={actions as Actions}><App state={state} /></ActionsContext.Provider></MemoryRouter>);
}
const card = (name: string) => screen.getByRole("heading", { name }).closest("article")!;

describe("todo 29 gap 1: a new agent key appears", () => {
  it("maps the Hyperliquid key in status.keys with its expiry; a retired venue (arcus) and a policy agent are not listed", () => {
    const keys = keysFromStatus(0, [
      { venue: "hl-tradexyz", state: "active", validUntilMs: NOW + 30 * DAY, expiresSoon: false },
      { venue: "arcus", state: "pending", validUntilMs: NOW + 30 * DAY, expiresSoon: false },
      { venue: "rhc-spot", state: "pending", validUntilMs: null, expiresSoon: false },
    ]);
    expect(keys).toEqual([
      expect.objectContaining({ venue: "Hyperliquid", status: "active", expiresAtMs: NOW + 30 * DAY, expiresSoon: false }),
    ]);
  });
  it("hl-core, hl-tradexyz and hl-kinetiq keys land on the one Hyperliquid card, the most usable key shown", () => {
    const keys = keysFromStatus(0, [
      { venue: "hl-core", state: "pending", validUntilMs: NOW + 30 * DAY, expiresSoon: false },
      { venue: "hl-kinetiq", state: "active", validUntilMs: NOW + 20 * DAY, expiresSoon: false },
      { venue: "hl-tradexyz", state: "active", validUntilMs: NOW + 10 * DAY, expiresSoon: false },
    ]);
    expect(keys).toEqual([expect.objectContaining({ id: "0-hl", venue: "Hyperliquid", status: "active", expiresAtMs: NOW + 20 * DAY })]);
    expect(keysFromStatus(1, [{ venue: "hl-core", state: "active", validUntilMs: NOW + DAY, expiresSoon: true }])).toEqual([expect.objectContaining({ venue: "Hyperliquid", account: 1 })]);
    page("/agents", { ...mocks.connected, keys });
    expect(screen.getAllByRole("article")).toHaveLength(1);
  });
  it("the Agents page shows a fresh key's expiry and only the Hyperliquid card", () => {
    const keys = keysFromStatus(0, [{ venue: "hl-tradexyz", state: "active", validUntilMs: NOW + 30 * DAY, expiresSoon: false }]);
    page("/agents", { ...mocks.connected, keys });
    expect(card("Hyperliquid").textContent).toMatch(/Expiry:/);
    expect(card("Hyperliquid").querySelector("button")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Arcus" })).toBeNull();
    expect(screen.getAllByRole("article")).toHaveLength(1);
  });
  it("a requested (pending) Hyperliquid key is offered for approval", () => {
    const keys = keysFromStatus(0, [{ venue: "hl-tradexyz", state: "pending", validUntilMs: NOW + 30 * DAY, expiresSoon: false }]);
    page("/agents", { ...mocks.connected, keys });
    expect(card("Hyperliquid").textContent).toMatch(/Approve key/);
  });
  it("a key within the warning window is offered for renewal", () => {
    const keys = keysFromStatus(0, [{ venue: "hl-tradexyz", state: "active", validUntilMs: NOW + DAY, expiresSoon: true }]);
    const approve = vi.fn(async () => {});
    page("/agents", { ...mocks.connected, region: "open", keys }, { approve });
    fireEvent.click(screen.getByRole("button", { name: "Approve a new key" }));
    expect(approve).toHaveBeenCalledWith("hl", 0);
  });
});

describe("todo 29 gap 4: balances use each token's own decimals", () => {
  it("reads decimals() on chain: 2.5 WHYPE (18) and 1000 USDC (6), never a fixed 6", async () => {
    const f = await import("../../src/wiring/factory");
    const WHYPE = "0x00000000000000000000000000000000000075a1", USDC = "0x0000000000000000000000000000000000000d06", V = "0x00000000000000000000000000000000000a11ce";
    const dec: Record<string, number> = { [WHYPE]: 18, [USDC]: 6 }, bal: Record<string, bigint> = { [WHYPE]: 25n * 10n ** 17n, [USDC]: 1_000_000_000n };
    f._setClientForTests({ readContract: async (q: { address: string; functionName: string }) => (q.functionName === "decimals" ? dec[q.address] : bal[q.address]) } as never);
    try {
      const out = await f.vaultBalances(V, [{ symbol: "WHYPE", address: WHYPE }, { symbol: "USDC", address: USDC }]);
      expect(out).toEqual([{ token: "WHYPE", amount: "2.5" }, { token: "USDC", amount: "1000" }]);
    } finally { f._setClientForTests(null); }
  });
});

describe("todo 29 gap 3: a verified statement reads verified", () => {
  it("rows for posted epochs say not checked yet; a checked one carries its day and proof result", () => {
    const rows = statementRows(12, { 12: { day: "2026-11-11", proofOk: true }, 11: { day: "2026-11-10", proofOk: false } });
    expect(rows.map((r) => r.epoch)).toEqual([12, 11, 10, 9, 8]);
    expect(rows[0]).toMatchObject({ period: "2026-11-11", proof: "verified" });
    expect(rows[1]).toMatchObject({ period: "2026-11-10", proof: "failed" });
    expect(rows[2].proof).toBe("pending");
    expect(JSON.stringify(rows)).not.toMatch(/not opened/);
  });
  it("the Statements page shows the day and verified, and never 'waiting' for a posted epoch", () => {
    page("/statements", { ...mocks.connected, statements: statementRows(3, { 3: { day: "2026-11-11", proofOk: true } }) });
    const items = screen.getAllByRole("listitem");
    expect(items[0].textContent).toMatch(/Day: 2026-11-11\. Proof: verified/);
    expect(items[1].textContent).not.toMatch(/waiting|not opened/);
  });
});

describe("seats: the service's state is said in plain words, and the old request key field is gone", () => {
  const active = { venue: "hl-tradexyz", state: "active" as const, validUntilMs: NOW + 30 * DAY, expiresSoon: false };
  it("a key carries no request key state, whatever the status reply holds", () => {
    const k = keysFromStatus(0, [active])[0];
    expect(Object.keys(k).sort()).toEqual(["account", "expiresAtMs", "expiresSoon", "id", "scope", "status", "venue"]);
  });
  it("maps the service's answers: 2xx is a seat, 401 none, 503 at_capacity full, 429 busy, anything else down", () => {
    expect(serviceStateOf(200)).toBe("seat");
    expect(serviceStateOf(401, "unauthorized")).toBe("none");
    expect(serviceStateOf(503, "at_capacity")).toBe("full");
    expect(serviceStateOf(503, "internal")).toBe("down");
    expect(serviceStateOf(429, "rate_limited")).toBe("busy");
    expect(serviceStateOf(null)).toBe("down");
    expect(serviceStateOf(500, "internal")).toBe("down");
  });
  it("the Agents page says a full service in plain words, with the exit sentence, and never the old words", () => {
    page("/agents", mocks.serviceFull);
    const st = document.querySelector('[role="status"]');
    expect(st?.textContent).toBe(SERVICE_COPY.full);
    expect(st?.textContent).toContain("Exit does not depend on this");
    expect(document.body.textContent).not.toMatch(/Request key|not-armed|armed/);
  });
  it("the Agents page says busy, and says a held place without an alert", () => {
    page("/agents", mocks.serviceBusy);
    expect(document.querySelector('[role="status"]')?.textContent).toBe(SERVICE_COPY.busy);
    cleanup();
    page("/agents", mocks.seated);
    expect(document.querySelector('[role="status"]')).toBeNull();
    expect(document.body.textContent).toContain(SERVICE_COPY.seat);
    expect(document.body.textContent).not.toMatch(/Request key|not-armed|armed/);
  });
  it("the Status page has one Service line per state, and none when the service was never asked", () => {
    for (const [name, want] of [["seated", SERVICE_COPY.seat], ["noSeat", SERVICE_COPY.none], ["serviceFull", SERVICE_COPY.full], ["serviceBusy", SERVICE_COPY.busy], ["serviceDown", SERVICE_COPY.down]] as const) {
      page("/status", mocks[name]);
      expect(document.body.textContent).toContain(want);
      cleanup();
    }
    page("/status", mocks.connected);
    expect(document.body.textContent).not.toContain("Service");
  });
});
