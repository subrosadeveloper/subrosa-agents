// Todo 29 gap 2: a new user sees the vault address to fund (fixed by owner and salt before the vault exists) and can get
// the vault opened: by the relayer once it holds funds, or now by sending the open signature from their own wallet.
// Gap 5: every button on Connect and Mandate does something.
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeFunctionData, type Address } from "viem";
import { App } from "../../src/App";
import { mocks } from "../../src/mocks";
import type { AppState } from "../../src/types";
import { ActionsContext, type Actions } from "../../src/wiring/actions";
import { contractsFor } from "../../src/wiring/contracts";
import { FACTORY_ABI, _setClientForTests } from "../../src/wiring/factory";
import { currentMasters, derive } from "../../src/wiring/session";
import { ACCOUNT_SALT, openPolicy, openVault, predictedVault } from "../../src/wiring/vault";
import { vaultAddress } from "../../../sdk/src/vault";
import { mockFetch, setup } from "./helpers";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); _setClientForTests(null); });

function page(path: string, state: AppState, actions: Partial<Actions>) {
  render(<MemoryRouter initialEntries={[path]}><ActionsContext.Provider value={actions as Actions}><App state={state} /></ActionsContext.Provider></MemoryRouter>);
}
const MASTER = "0x00000000000000000000000000000000000b0b01", PREDICTED = "0x00000000000000000000000000000000000a11ce";
const unopened = (balances: { token: string; amount: string }[]): AppState => ({
  ...mocks.newUser,
  accounts: [{ index: 0, label: "Account 1", master: MASTER, vault: PREDICTED, opened: false, balances }],
});

describe("todo 29 gap 2: open a vault", () => {
  it("the vault address is the CREATE2 address from the factory for account 1's master and the account salt", () => {
    const c = contractsFor(31337);
    expect(predictedVault(31337, MASTER as Address)).toBe(vaultAddress(c.factory, c.implementation, MASTER as Address, ACCOUNT_SALT));
  });
  it("self-submit: the master signs openBySig and the connected wallet sends it to the factory; no relayer call", async () => {
    const f = setup();
    await derive();
    const m = currentMasters()[0];
    _setClientForTests({ readContract: async () => 0n } as never);
    const { seen } = mockFetch(() => { throw new Error("no service call expected"); });
    const policy = openPolicy({ perOrderUsd: 500, grossUsd: 5000 });
    expect(policy).toMatchObject({ maxTradeUsd6: 500_000_000n, dayCapUsd6: 5_000_000_000n, agent: "0x0000000000000000000000000000000000000000" });
    const v = await openVault(m, ACCOUNT_SALT, policy, { chainId: 31337, selfSubmit: true });
    expect(v).toBe(predictedVault(31337, m.address));
    expect(seen.length).toBe(0);
    expect(f.calls.sent.length).toBe(1);
    expect(f.calls.sent[0].to).toBe(contractsFor(31337).factory);
    const call = decodeFunctionData({ abi: FACTORY_ABI, data: f.calls.sent[0].data });
    expect(call.functionName).toBe("openBySig");
    expect(call.args[0]).toBe(m.address);
    expect(call.args[1]).toBe(ACCOUNT_SALT);
  });
  it("the Accounts page shows the address to fund and both ways to open", () => {
    const openVaultFn = vi.fn(async () => {});
    page("/accounts", unopened([]), { openVault: openVaultFn });
    expect(screen.getByText("Vault address to fund")).toBeTruthy();
    expect(screen.getByText(PREDICTED)).toBeTruthy();
    const relayed = screen.getByRole("button", { name: "Open with the relayer" }) as HTMLButtonElement;
    expect(relayed.disabled).toBe(true); // nothing deposited yet: the relayer opens only funded vaults
    fireEvent.click(screen.getByRole("button", { name: "Open and pay the gas myself" }));
    expect(openVaultFn).toHaveBeenCalledWith(0, true);
  });
  it("once the address holds funds the relayer button opens it", () => {
    const openVaultFn = vi.fn(async () => {});
    page("/accounts", unopened([{ token: "USDC", amount: "1000" }]), { openVault: openVaultFn });
    fireEvent.click(screen.getByRole("button", { name: "Open with the relayer" }));
    expect(openVaultFn).toHaveBeenCalledWith(0, false);
  });
});

describe("todo 29 gap 5: buttons with no handler", () => {
  it("Mandate: Save mandate saves the limits", () => {
    const saveLimits = vi.fn(async () => {});
    page("/mandate", mocks.connected, { saveLimits });
    fireEvent.click(screen.getByRole("button", { name: "Save mandate" }));
    expect(saveLimits).toHaveBeenCalledWith(500, 5000);
  });
  it("Connect: the WalletConnect row answers (no project id in this build)", () => {
    vi.stubEnv("VITE_WC_PROJECT_ID", "");
    page("/connect", mocks.disconnected, { connect: vi.fn(async () => {}) });
    fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
    fireEvent.click(screen.getByRole("button", { name: /^WalletConnect/ }));
    expect(screen.getByRole("alert").textContent).toMatch(/installed wallet/);
    vi.unstubAllEnvs();
  });
});
