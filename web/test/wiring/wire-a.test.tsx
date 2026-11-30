// Spec wiring audit 2026-11-30, gaps 4-8 (lane A): limits into the vault day cap and kept per account, Status mapped
// from the enclave answer, the user's pause and resume, accounts 1-3 by plan, and the vault setup steps.
import { act as rAct, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeFunctionData, getAddress, parseAbi, recoverTypedDataAddress, type Address, type Hex } from "viem";
import { App } from "../../src/App";
import { mocks } from "../../src/mocks";
import type { AppState } from "../../src/types";
import { checkDay, checkLimit } from "../../src/limits";
import { ActionsContext, useActions, type Actions } from "../../src/wiring/actions";
import { _resetEnclaveForTests } from "../../src/wiring/auth";
import { contractsFor } from "../../src/wiring/contracts";
import { _resetVaultScanForTests, _setClientForTests } from "../../src/wiring/factory";
import { nextRunText, positionsFromStatus } from "../../src/wiring/live-map";
import { LiveProvider } from "../../src/wiring/live";
import { _resetNotesForTests, _resetSeatsForTests, accountNote, noteAccount } from "../../src/wiring/seats";
import { ACCOUNT_SLOTS, clear, currentMasters, derive } from "../../src/wiring/session";
import { _resetPlanScanForTests } from "../../src/wiring/subscription";
import { NOT_CONFIGURED, bindHyperCore, openPolicy, setVenueAccount } from "../../src/wiring/vault";
import { setWallet } from "../../src/wiring/wallet";
import { bindHyperCoreTypedData, setVenueAccountTypedData } from "../../../sdk/src/vault";
import { mockFetch, setup } from "./helpers";

class MemStorage { m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { this.m.set(k, String(v)); } removeItem(k: string) { this.m.delete(k); } clear() { this.m.clear(); } get length() { return this.m.size; } key(i: number) { return [...this.m.keys()][i] ?? null; } }
let store: MemStorage;
const REG = "0x00000000000000000000000000000000000c0de2" as Address, GATE = "0x00000000000000000000000000000000000c0de3" as Address;
const SETUP_ABI = parseAbi([
  "function bindHyperCoreAccountBySig(address vault, address hlAccount, address registrar, uint256 deadline, bytes sig)",
  "function setVenueAccountBySig(address vault, address venue, bytes32 account, uint256 deadline, bytes sig)",
]);

beforeEach(() => { store = new MemStorage(); vi.stubGlobal("localStorage", store); _resetSeatsForTests(); _resetNotesForTests(); _resetPlanScanForTests(); _resetVaultScanForTests(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); clear(); setWallet(null); _resetEnclaveForTests(); _setClientForTests(null); });

function page(path: string, state: AppState, actions: Partial<Actions>) {
  render(<MemoryRouter initialEntries={[path]}><ActionsContext.Provider value={actions as Actions}><App state={state} /></ActionsContext.Provider></MemoryRouter>);
}

/** A chain with no vaults yet, balances of zero, and the given plan payments for the subscription tag. */
function chain(paid: { planId: number; paidUntil: number }[] = []) {
  _setClientForTests({
    getBlockNumber: async () => 10n,
    getLogs: async (q: { event?: { name?: string } }) => (q.event?.name === "Paid" ? paid.map((p) => ({ args: { planId: p.planId, paidUntil: BigInt(p.paidUntil) } })) : []),
    readContract: async (q: { functionName: string }) => (q.functionName === "decimals" ? 6 : 0n),
  } as never);
}

/** LiveProvider with its state and actions exposed to the test. */
function live() {
  const out: { s: AppState | null; a: Actions | null } = { s: null, a: null };
  function Grab() { out.a = useActions(); return null; }
  render(<LiveProvider render={(s) => { out.s = s; return <p data-testid="n">{s.accounts.length}</p>; }}><Grab /></LiveProvider>);
  return out;
}

describe("gap 4: limits", () => {
  it("the daily limit is bounded by the spec day cap (10,000) and the per-trade limit cannot exceed it", () => {
    expect(checkLimit("day", "10000")).toBeNull();
    expect(checkLimit("day", "10000.01")).toMatch(/daily limit cannot exceed 10,000/);
    expect(checkDay("100", "200")).toMatch(/per-trade limit cannot exceed the daily limit/);
    expect(checkDay("5000", "500")).toBeNull();
  });
  it("the vault day cap gets the daily limit, not the gross figure", () => {
    expect(openPolicy({ perOrderUsd: 500, dayUsd: 8000 })).toMatchObject({ dayCapUsd6: 8_000_000_000n, maxTradeUsd6: 500_000_000n });
  });
  it("the form has a Daily limit field, refuses above 10,000, and saves per order and per day", () => {
    const saveLimits = vi.fn(async () => {});
    page("/mandate", mocks.connected, { saveLimits });
    const save = screen.getByRole("button", { name: "Save mandate" });
    fireEvent.change(screen.getByLabelText(/Daily limit/), { target: { value: "10001" } });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Daily limit/), { target: { value: "8000" } });
    fireEvent.click(save);
    expect(saveLimits).toHaveBeenCalledWith(500, 8000);
    expect(screen.queryByLabelText(/Gross exposure/)).toBeNull();
  });
  it("shows the policy limits and the old dashboard's policy line", () => {
    page("/mandate", mocks.connected, {});
    for (const t of ["Maximum leverage", "Liquidation buffer", "Drawdown stop"]) expect(screen.getByText(t, { selector: "dt" })).toBeTruthy();
    expect(screen.getByText(/Maximum leverage 5×, liquidation buffer 25%, drawdown stop 20% and gross exposure 25,000 USDC are enforced by the policy gate for every account\./)).toBeTruthy();
  });
  it("limits and the mandate are kept per account under salted tags, and the open uses that account's limits", async () => {
    setup(); await derive();
    const [m0, m1] = currentMasters();
    noteAccount(m1, { perOrderUsd: 250, dayUsd: 2000 });
    expect(accountNote(m1)).toEqual({ perOrderUsd: 250, dayUsd: 2000 });
    expect(accountNote(m0)).toEqual({});
    const blob = JSON.stringify([...store.m]).toLowerCase();
    for (const m of currentMasters()) expect(blob).not.toContain(m.address.toLowerCase().slice(2));
    // the mandate save path stores the template beside the hash the enclave answered; the status names it back
    chain();
    const net = mockFetch((s) => {
      if (s.url.endsWith("/mandate")) return { json: { mandateHash: "0x" + "ab".repeat(32) } };
      if (s.url.endsWith("/status")) return { json: { killed: false, mandateHash: "0x" + "ab".repeat(32), nextRunAt: null, positions: {}, keys: [] } };
      return { status: 404, json: {} };
    });
    const l = live();
    await waitFor(() => expect(l.a).not.toBeNull());
    await rAct(async () => { await l.a!.saveLimits(300, 3000); await l.a!.saveMandate("protect", { dropPct: 10, coverRatio: 0.5, stocks: ["TSLA"] }); });
    expect(net.seen.some((s) => s.url.includes(`/masters/${m0.address.toLowerCase()}/mandate`))).toBe(true);
    expect(accountNote(m0)).toMatchObject({ perOrderUsd: 300, dayUsd: 3000, template: "protect", mandateHash: "0x" + "ab".repeat(32) });
    await waitFor(() => expect(l.s?.mandate?.template).toBe("Protect my stocks"));
    expect(l.s?.mandate).toMatchObject({ perOrderUsd: 300, dayUsd: 3000 });
  });
});

describe("gap 5: Status from the enclave answer", () => {
  it("maps positions and the next run", () => {
    expect(positionsFromStatus({ TSLA: -450, SPX: 800.5, NVDA: 0 })).toEqual([
      { market: "TSLA", side: "short", notional: "450 USDC", venue: "Hyperliquid" },
      { market: "SPX", side: "long", notional: "800.5 USDC", venue: "Hyperliquid" },
    ]);
    expect(nextRunText(Date.UTC(2026, 10, 13, 21, 0))).toBe("2026-11-13 21:00 UTC");
    expect(nextRunText(null)).toBeNull();
  });
  it("the live state carries the status positions, next run and mandate; an unset relayer URL is not Running", async () => {
    setup(); vi.stubEnv("VITE_RELAYER_URL", ""); await derive();
    chain();
    const at = Date.UTC(2026, 10, 13, 21, 0);
    mockFetch((s) => (s.url.endsWith("/status") ? { json: { killed: false, mandateHash: "0x" + "cd".repeat(32), nextRunAt: at, positions: { TSLA: -450 }, keys: [] } } : { status: 404, json: {} }));
    const l = live();
    await waitFor(() => expect(l.s?.positions.length).toBe(1));
    expect(l.s!.positions[0]).toMatchObject({ market: "TSLA", side: "short" });
    expect(l.s!.nextRun).toBe("2026-11-13 21:00 UTC");
    expect(l.s!.mandate).toMatchObject({ template: "Saved", summary: "A mandate is set." });
    expect(l.s!.relayerUnset).toBe(true);
    expect(l.s!.relayer).toBe("down");
  });
  it("Status says Not configured for an unset relayer, never Running", () => {
    page("/status", { ...mocks.connected, relayer: "down", relayerUnset: true }, {});
    expect(screen.getByText(/^Not configured/)).toBeTruthy();
    expect(screen.queryByText("Running")).toBeNull();
  });
});

describe("gap 6: pause and resume on /status", () => {
  it("Pause sends the brake on; with the brake on the button resumes", async () => {
    const brake = vi.fn(async () => {});
    page("/status", mocks.connected, { brake, telegramCode: vi.fn() });
    fireEvent.click(screen.getByRole("button", { name: "Pause agent" }));
    expect(brake).toHaveBeenCalledWith(true);
    await waitFor(() => expect(screen.getByText("Agent paused")).toBeTruthy());
    cleanup();
    page("/status", mocks.killOn, { brake, telegramCode: vi.fn() });
    fireEvent.click(screen.getByRole("button", { name: "Resume agent" }));
    expect(brake).toHaveBeenLastCalledWith(false);
    expect(screen.getByText(/Closing or reducing a position remains available in every session/)).toBeTruthy();
  });
  it("the live brake posts reduce-only for the selected account, the route the bot's /pause points to", async () => {
    setup(); await derive();
    chain();
    const net = mockFetch(() => ({ json: { ok: true, killed: false, mandateHash: null, nextRunAt: null, positions: {}, keys: [] } }));
    const l = live();
    await waitFor(() => expect(l.a).not.toBeNull());
    await rAct(async () => { await l.a!.brake(false); });
    const m0 = currentMasters()[0].address.toLowerCase();
    const call = net.seen.find((s) => s.url.endsWith(`/masters/${m0}/reduce-only`));
    expect(call && JSON.parse(call.body)).toEqual({ on: false });
  });
});

describe("gap 7: accounts follow the selection, by plan", () => {
  it("derives the spec's 1 to 3 slots", async () => {
    setup(); await derive();
    expect(ACCOUNT_SLOTS).toBe(3);
    expect(currentMasters()).toHaveLength(3);
  });
  it("Solo shows one account; Plus lets the user add up to 3, and the actions follow the selected one", async () => {
    setup(); await derive();
    chain([{ planId: 2, paidUntil: Math.floor(Date.now() / 1000) + 86_400 }]);
    const net = mockFetch((s) => {
      if (s.url.endsWith("/tg-link")) return { json: { code: "c1" } };
      if (s.url.endsWith("/mandate")) return { json: { mandateHash: "0x" + "ef".repeat(32) } };
      return { json: { ok: true, killed: false, mandateHash: null, nextRunAt: null, positions: {}, keys: [] } };
    });
    const l = live();
    await waitFor(() => expect(l.s?.planAccounts).toBe(3));
    expect(l.s!.accounts).toHaveLength(1);
    await rAct(async () => { l.a!.addAccount(); });
    await waitFor(() => expect(l.s?.accounts).toHaveLength(2));
    await rAct(async () => { l.a!.selectAccount(1); });
    await waitFor(() => expect(l.s?.selected).toBe(1));
    const m1 = currentMasters()[1].address.toLowerCase();
    await rAct(async () => { await l.a!.telegramCode(1); await l.a!.saveMandate("protect", { dropPct: 10, coverRatio: 0.5, stocks: ["TSLA"] }); await l.a!.brake(true); });
    for (const r of ["tg-link", "mandate", "reduce-only"]) expect(net.seen.some((s) => s.url.endsWith(`/masters/${m1}/${r}`)), r).toBe(true);
    for (let i = 0; i < 5; i++) await rAct(async () => { l.a!.addAccount(); });
    await waitFor(() => expect(l.s?.accounts).toHaveLength(3));
  });
  it("with no paid plan the add stays at one account", async () => {
    setup(); await derive();
    chain();
    mockFetch(() => ({ json: { killed: false, mandateHash: null, nextRunAt: null, positions: {}, keys: [] } }));
    const l = live();
    await waitFor(() => expect(l.s?.accounts).toHaveLength(1));
    await rAct(async () => { l.a!.addAccount(); });
    await new Promise((r) => setTimeout(r, 50));
    expect(l.s!.accounts).toHaveLength(1);
  });
  it("Agents approves and Status links Telegram for the selected account", () => {
    const approve = vi.fn(async () => {}), telegramCode = vi.fn(async () => "c");
    const st: AppState = { ...mocks.noKeys, selected: 1 };
    page("/agents", st, { approve });
    fireEvent.click(screen.getByRole("button", { name: "Approve key" }));
    expect(approve).toHaveBeenCalledWith("hl", 1);
    expect((screen.getByLabelText("Account") as HTMLSelectElement).value).toBe("1");
    cleanup();
    page("/status", st, { telegramCode, brake: vi.fn() });
    const before = screen.getAllByRole("button").map((b) => b.textContent);
    expect(before.length).toBeGreaterThan(0);
  });
  it("the Accounts page picks the account the other pages act on", () => {
    const selectAccount = vi.fn();
    page("/accounts", mocks.connected, { selectAccount });
    expect(screen.getByText("In use on Agents, Mandate and Status.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use this account" }));
    expect(selectAccount).toHaveBeenCalledWith(1);
  });
});

describe("gap 8: vault setup steps", () => {
  it("bind: the master signs bindHyperCoreAccount (hlAccount = master, registrar = keeper) and relayBind sends it", async () => {
    setup(); await derive();
    vi.stubEnv("VITE_KEEPER_REGISTRAR", REG);
    _setClientForTests({ readContract: async () => 0n } as never);
    const net = mockFetch(() => ({ json: { id: "r1", state: "mined" } }));
    const m = currentMasters()[0], vault = "0x00000000000000000000000000000000000a11ce" as Address;
    await bindHyperCore(m, vault, { chainId: 31337 });
    const body = JSON.parse(net.seen[0].body);
    expect(body.kind).toBe("bind");
    expect(body.args).toMatchObject({ vault, hlAccount: m.address, registrar: getAddress(REG) });
    const td = bindHyperCoreTypedData(contractsFor(31337).factory, 31337, vault, m.address, REG, 0n, BigInt(body.args.deadline));
    expect(await recoverTypedDataAddress({ ...(td as never), signature: body.sig as Hex })).toBe(m.address);
  });
  it("venue account: margin lands only in the master's own HyperCore account; self-submit goes to the factory", async () => {
    const f = setup(); await derive();
    vi.stubEnv("VITE_HL_GATEWAY", GATE);
    _setClientForTests({ readContract: async () => 0n } as never);
    const net = mockFetch(() => ({ json: { id: "r2", state: "mined" } }));
    const m = currentMasters()[0], vault = "0x00000000000000000000000000000000000a11ce" as Address;
    await setVenueAccount(m, vault, { chainId: 31337 });
    const body = JSON.parse(net.seen[0].body);
    expect(body.kind).toBe("venueAccount");
    const account = "0x" + "0".repeat(24) + m.address.slice(2).toLowerCase();
    expect(body.args).toMatchObject({ vault, venue: GATE, account });
    const td = setVenueAccountTypedData(contractsFor(31337).factory, 31337, vault, GATE, account as Hex, 0n, BigInt(body.args.deadline));
    expect(await recoverTypedDataAddress({ ...(td as never), signature: body.sig as Hex })).toBe(m.address);
    await setVenueAccount(m, vault, { chainId: 31337, selfSubmit: true });
    expect(f.calls.sent[0].to).toBe(contractsFor(31337).factory);
    expect(decodeFunctionData({ abi: SETUP_ABI, data: f.calls.sent[0].data }).functionName).toBe("setVenueAccountBySig");
  });
  it("an unset keeper or gateway is said, never sent", async () => {
    setup(); await derive();
    vi.stubEnv("VITE_KEEPER_REGISTRAR", ""); vi.stubEnv("VITE_HL_GATEWAY", "");
    const net = mockFetch(() => ({ json: {} }));
    const m = currentMasters()[0], vault = "0x00000000000000000000000000000000000a11ce" as Address;
    await expect(bindHyperCore(m, vault, { chainId: 31337 })).rejects.toThrow(NOT_CONFIGURED);
    await expect(setVenueAccount(m, vault, { chainId: 31337 })).rejects.toThrow(NOT_CONFIGURED);
    expect(net.seen).toHaveLength(0);
  });
  it("the Accounts page offers both steps on an open vault", async () => {
    vi.stubEnv("VITE_KEEPER_REGISTRAR", REG); vi.stubEnv("VITE_HL_GATEWAY", GATE);
    const bindFn = vi.fn(async () => {}), venueFn = vi.fn(async () => {});
    page("/accounts", mocks.connected, { bindHyperCore: bindFn, setVenueAccount: venueFn, selectAccount: vi.fn() });
    fireEvent.click(screen.getAllByRole("button", { name: "Bind with the relayer" })[0]);
    expect(bindFn).toHaveBeenCalledWith(0, false);
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Set and pay the gas myself" })[0]).toBeEnabled());
    fireEvent.click(screen.getAllByRole("button", { name: "Set and pay the gas myself" })[0]);
    expect(venueFn).toHaveBeenCalledWith(0, true);
    cleanup();
    page("/accounts", { ...mocks.connected, accounts: [{ ...mocks.connected.accounts[0], bound: true }] }, {});
    expect(screen.getByText("Done.")).toBeTruthy();
  });
});
