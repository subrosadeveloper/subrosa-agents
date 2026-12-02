// crypto-site-intake#4, error state: when the vault read on the chain fails, the live state says so (chainUnread)
// instead of looking like a user with no accounts; when the chain answers, the flag stays off.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { _resetEnclaveForTests } from "../../src/wiring/auth";
import { _resetVaultScanForTests, _setClientForTests } from "../../src/wiring/factory";
import { LiveProvider } from "../../src/wiring/live";
import { _resetNotesForTests, _resetSeatsForTests } from "../../src/wiring/seats";
import { clear, derive } from "../../src/wiring/session";
import { _resetPlanScanForTests } from "../../src/wiring/subscription";
import { setWallet } from "../../src/wiring/wallet";
import { mockFetch, setup } from "./helpers";

class MemStorage { m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { this.m.set(k, String(v)); } removeItem(k: string) { this.m.delete(k); } clear() { this.m.clear(); } get length() { return this.m.size; } key(i: number) { return [...this.m.keys()][i] ?? null; } }
beforeEach(() => { vi.stubGlobal("localStorage", new MemStorage()); _resetSeatsForTests(); _resetNotesForTests(); _resetPlanScanForTests(); _resetVaultScanForTests(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); clear(); setWallet(null); _resetEnclaveForTests(); _setClientForTests(null); });

function show() {
  render(<LiveProvider render={(s) => <p data-testid="s">{`${s.loaded}|${s.chainUnread === true}|${s.accounts.length}`}</p>} />);
}

describe("live state: chain read error is not an empty account list", () => {
  it("a failing vault read sets chainUnread", async () => {
    setup(); await derive();
    _setClientForTests({
      getBlockNumber: async () => { throw new Error("rpc down"); },
      getLogs: async () => { throw new Error("rpc down"); },
      readContract: async () => { throw new Error("rpc down"); },
    } as never);
    mockFetch(() => ({ status: 404, json: {} }));
    show();
    await waitFor(() => expect(screen.getByTestId("s").textContent).toBe("true|true|0"));
  });
  it("a chain that answers leaves chainUnread off", async () => {
    setup(); await derive();
    _setClientForTests({
      getBlockNumber: async () => 10n,
      getLogs: async () => [],
      readContract: async (q: { functionName: string }) => (q.functionName === "decimals" ? 6 : 0n),
    } as never);
    mockFetch(() => ({ status: 404, json: {} }));
    show();
    await waitFor(() => expect(screen.getByTestId("s").textContent).toMatch(/^true\|false\|[1-3]$/));
  });
});
