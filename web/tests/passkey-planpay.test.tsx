// Overview W1 "web app with passkeys" and Overview §7 plans (Solo, Plus) in the glass dashboard: the Connect page
// saves and unlocks with a passkey, and the Accounts page pays a plan in a dialog. The wiring is mocked here; the
// crypto and the transactions are covered by passkey.test.ts and subscription.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { App } from "../src/App";
import { mocks } from "../src/mocks";
import type { AppState } from "../src/types";
import { ActionsContext, type Actions } from "../src/wiring/actions";
import { SEALED_ROOT_ITEM } from "../src/wiring/passkey";
import { clear, derive } from "../src/wiring/session";
import { setup } from "../test/wiring/helpers";

const NO_PRF = /This browser cannot keep your key with a passkey/;

function fakeActions(o: Partial<Actions> = {}): Actions {
  return {
    savePasskey: vi.fn(async () => "saved" as const),
    unlockPasskey: vi.fn(async () => "unlocked" as const),
    payPlan: vi.fn(async () => {}),
    paidUntil: vi.fn(async () => 0),
    ...o,
  } as unknown as Actions;
}
function renderWith(path: string, state: AppState, act: Actions) {
  return render(<ActionsContext.Provider value={act}><MemoryRouter initialEntries={[path]}><App state={state} /></MemoryRouter></ActionsContext.Provider>);
}
const savedPasskey = () => localStorage.setItem(SEALED_ROOT_ITEM, JSON.stringify({ v: 1, id: "aWQ", iv: "aXY", ct: "Y3Q" }));

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
  vi.stubGlobal("PublicKeyCredential", function PublicKeyCredential() {});
  if (!navigator.credentials) Object.defineProperty(navigator, "credentials", { configurable: true, value: { create: vi.fn(), get: vi.fn() } });
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute("open"); };
  }
});
afterEach(() => { cleanup(); clear(); localStorage.clear(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
/** The wallet signature has derived the accounts in this session (a throwaway test wallet). */
async function unlock() { setup(); await derive(); }

describe("Connect: passkeys", () => {
  const unlocked = mocks.relayerDown;

  it("after the wallet signature: Save with a passkey, then the saved note", async () => {
    await unlock();
    const act = fakeActions();
    renderWith("/connect", unlocked, act);
    fireEvent.click(screen.getByRole("button", { name: "Save with a passkey" }));
    expect(act.savePasskey).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("A passkey on this device unlocks your accounts. Nothing is stored server-side.")).toBeInTheDocument();
  });

  it("a browser without PRF saves nothing and says so", async () => {
    await unlock();
    renderWith("/connect", unlocked, fakeActions({ savePasskey: vi.fn(async () => "no_prf" as const) }));
    fireEvent.click(screen.getByRole("button", { name: "Save with a passkey" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(NO_PRF);
  });

  it("a saved passkey shows the note, not the save button", async () => {
    await unlock();
    savedPasskey();
    renderWith("/connect", unlocked, fakeActions());
    expect(screen.queryByRole("button", { name: "Save with a passkey" })).toBeNull();
    expect(screen.getByText(/A passkey on this device unlocks your accounts/)).toBeInTheDocument();
  });

  it("no save button before the accounts are unlocked", () => {
    renderWith("/connect", unlocked, fakeActions());
    expect(screen.queryByRole("button", { name: "Save with a passkey" })).toBeNull();
  });

  it("with a passkey saved on this device: Unlock with your passkey comes before the wallet options", async () => {
    savedPasskey();
    const act = fakeActions();
    renderWith("/connect", mocks.disconnected, act);
    const unlock = screen.getByRole("button", { name: "Unlock with your passkey" });
    const wallet = screen.getByRole("button", { name: "Connect wallet" });
    expect(unlock.compareDocumentPosition(wallet) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(unlock);
    expect(act.unlockPasskey).toHaveBeenCalledTimes(1);
  });

  it("an unlock that cannot use the passkey asks for the wallet signature", async () => {
    savedPasskey();
    renderWith("/connect", mocks.disconnected, fakeActions({ unlockPasskey: vi.fn(async () => "no_prf" as const) }));
    fireEvent.click(screen.getByRole("button", { name: "Unlock with your passkey" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(NO_PRF);
  });

  it("no unlock button once the accounts are unlocked", async () => {
    savedPasskey();
    await unlock();
    renderWith("/connect", unlocked, fakeActions());
    expect(screen.queryByRole("button", { name: "Unlock with your passkey" })).toBeNull();
  });

  it("no unlock button without a saved passkey", () => {
    renderWith("/connect", mocks.disconnected, fakeActions());
    expect(screen.queryByRole("button", { name: "Unlock with your passkey" })).toBeNull();
  });
});

describe("Accounts: plan pay", () => {
  const withAccounts = mocks.relayerDown;

  it("opens the plan dialog with Solo and Plus and pays the chosen plan id for one month", async () => {
    await unlock();
    const act = fakeActions();
    renderWith("/accounts", withAccounts, act);
    fireEvent.click(screen.getByRole("button", { name: "Pay for a plan" }));
    const dialog = await screen.findByRole("dialog", { name: "Your plan" });
    const group = within(dialog).getByRole("group", { name: "Choose a plan" });
    expect(within(group).getByRole("heading", { name: "Solo" })).toBeInTheDocument();
    expect(within(group).getByRole("heading", { name: "Plus" })).toBeInTheDocument();
    expect(await within(dialog).findByText("Not paid yet")).toBeInTheDocument();
    fireEvent.click(within(group).getByRole("button", { name: "Plus · 49 / month" }));
    expect(act.payPlan).toHaveBeenCalledWith(2, 1);
    expect(await within(dialog).findByText("Plan paid")).toBeInTheDocument();
    fireEvent.click(within(group).getByRole("button", { name: "Solo · 19 / month" }));
    expect(act.payPlan).toHaveBeenLastCalledWith(1, 1);
  });

  it("a refused payment shows the reason", async () => {
    await unlock();
    renderWith("/accounts", withAccounts, fakeActions({ payPlan: vi.fn(async () => { throw new Error("Pay from a different account than any strategy account. Switch your wallet to another account and try again."); }) }));
    fireEvent.click(screen.getByRole("button", { name: "Pay for a plan" }));
    const dialog = await screen.findByRole("dialog", { name: "Your plan" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Solo · 19 / month" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(/different account than any strategy account/);
  });

  it("no plan button before the accounts are unlocked", () => {
    renderWith("/accounts", withAccounts, fakeActions());
    expect(screen.queryByRole("button", { name: "Pay for a plan" })).toBeNull();
  });
});
