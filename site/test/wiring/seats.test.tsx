// Video run console errors: 401s from the enclave on status for accounts with no seat, and a 404 for the latest
// statement before any day was posted. A "no seat" answer is remembered (salted, for a day) so the page stops
// asking; "none posted yet" is a normal empty answer.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, enclaveCall, _resetEnclaveForTests } from "../../src/wiring/auth";
import { LiveProvider } from "../../src/wiring/live";
import { NO_SEAT_TTL_MS, _resetSeatsForTests, noteSeat, seatState, shouldAskStatus } from "../../src/wiring/seats";
import { clear, currentMasters, derive } from "../../src/wiring/session";
import { setWallet } from "../../src/wiring/wallet";
import { mockFetch, setup } from "./helpers";

class MemStorage { m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { this.m.set(k, String(v)); } removeItem(k: string) { this.m.delete(k); } clear() { this.m.clear(); } get length() { return this.m.size; } key(i: number) { return [...this.m.keys()][i] ?? null; } }
let store: MemStorage;
beforeEach(() => { store = new MemStorage(); vi.stubGlobal("localStorage", store); _resetSeatsForTests(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); clear(); setWallet(null); _resetEnclaveForTests(); _resetSeatsForTests(); });

async function masters() { setup(); await derive(); return currentMasters(); }

describe("seat record", () => {
  it("starts unknown; a 401 unauthorized on a seat route records none; a later success records a seat", async () => {
    const [m0, m1] = await masters();
    expect(seatState(m1)).toBe("unknown");
    let status = 401;
    mockFetch(() => (status === 401 ? { status, json: { error: "unauthorized" } } : { json: { killed: false } }));
    await expect(enclaveCall(m1, "GET", `/v1/masters/${m1.address.toLowerCase()}/status`)).rejects.toBeInstanceOf(ApiError);
    expect(seatState(m1)).toBe("none");
    expect(seatState(m0)).toBe("unknown");
    expect(shouldAskStatus(m1)).toBe(false);
    expect(shouldAskStatus(m0)).toBe(true);
    status = 200;
    await enclaveCall(m1, "GET", `/v1/masters/${m1.address.toLowerCase()}/status`);
    expect(seatState(m1)).toBe("seat");
  });

  it("account 1 is always asked, and a no-seat answer expires after a day", async () => {
    const [m0, m1] = await masters();
    noteSeat(m0, "none", 1_000); noteSeat(m1, "none", 1_000);
    expect(shouldAskStatus(m0, 2_000)).toBe(true);
    expect(shouldAskStatus(m1, 2_000)).toBe(false);
    expect(shouldAskStatus(m1, 1_000 + NO_SEAT_TTL_MS + 1)).toBe(true);
  });

  it("a stale_ts 401 or a refusal on the agents routes is not a no-seat answer", async () => {
    const [, m1] = await masters();
    mockFetch((s) => (s.url.endsWith("/agents") ? { status: 401, json: { error: "unauthorized" } } : { status: 401, json: { error: "stale_ts", epoch: "e.1.0", now: Date.now(), after: 0 } }));
    await expect(enclaveCall(m1, "GET", `/v1/masters/${m1.address.toLowerCase()}/status`)).rejects.toBeInstanceOf(ApiError);
    await expect(enclaveCall(m1, "POST", `/v1/masters/${m1.address.toLowerCase()}/agents`, { venue: "hl-tradexyz" })).rejects.toBeInstanceOf(ApiError);
    expect(seatState(m1)).toBe("unknown");
  });

  it("storage holds salted tags only, never a master address; locked means unknown", async () => {
    const ms = await masters();
    for (const m of ms.slice(0, 3)) noteSeat(m, "none");
    const blob = JSON.stringify([...store.m]).toLowerCase();
    expect(blob).toContain("subrosa.seats.v1");
    for (const m of ms) expect(blob).not.toContain(m.address.toLowerCase().slice(2));
    const m1 = ms[1];
    clear();
    expect(seatState(m1)).toBe("unknown");
  });
});

describe("latest statement: none posted yet", () => {
  it("a 200 with epoch null shows no statements and the page still loads", async () => {
    setup(); setWallet(null);
    vi.stubEnv("VITE_RELAYER_URL", "http://relayer.test");
    const net = mockFetch((s) => (s.url.includes("statements.test") ? { json: { bookId: "0x" + "11".repeat(32), epoch: null } } : { status: 503, json: {} }));
    render(<LiveProvider render={(s) => <p data-testid="s">{`${s.relayer}|${s.statements.length}`}</p>} />);
    await waitFor(() => expect(screen.getByTestId("s").textContent).toBe("down|0"));
    expect(net.seen.some((s) => s.url.endsWith("/v1/epochs/latest"))).toBe(true);
  });
});
