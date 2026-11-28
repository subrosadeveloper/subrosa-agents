// WalletConnect on /connect: with a Reown project id the picker's WalletConnect row opens WalletConnect; without one it
// says so and the installed wallets still work. The WalletConnect provider is EIP-1193, so the wallet it gives follows the injected path.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stringToHex } from "viem";
import { App } from "../../src/App";
import { mocks } from "../../src/mocks";
import { ActionsContext, type Actions } from "../../src/wiring/actions";
import { WC_UNAVAILABLE } from "../../src/wiring/env";

const ACCOUNT = "0x00000000000000000000000000000000000b0b01";
const calls: { method: string; params?: unknown[] }[] = [];
const init = vi.fn();
const enable = vi.fn(async () => [ACCOUNT]);
vi.mock("@walletconnect/ethereum-provider", () => ({
  EthereumProvider: {
    init: async (o: unknown) => {
      init(o);
      return {
        enable, disconnect: vi.fn(async () => {}), on: vi.fn(),
        request: async (a: { method: string; params?: unknown[] }) => {
          calls.push(a);
          if (a.method === "eth_requestAccounts") return [ACCOUNT];
          if (a.method === "eth_chainId") return "0x1863d";
          if (a.method === "personal_sign") return "0xsig";
          return null;
        },
      };
    },
  },
}));

afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); init.mockClear(); enable.mockClear(); calls.length = 0; });

function page(actions: Partial<Actions>) {
  render(<MemoryRouter initialEntries={["/connect"]}><ActionsContext.Provider value={actions as Actions}><App state={mocks.disconnected} /></ActionsContext.Provider></MemoryRouter>);
}

const openPicker = () => fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
const wcRow = () => screen.getByRole("button", { name: /^WalletConnect/ });

describe("WalletConnect row in the wallet picker", () => {
  it("with no project id it shows a clear message and calls no connector; an installed wallet still connects", () => {
    vi.stubEnv("VITE_WC_PROJECT_ID", "");
    const provider = { request: vi.fn(async () => null) };
    vi.stubGlobal("ethereum", provider);
    const connectWalletConnect = vi.fn(async () => {});
    const connect = vi.fn(async () => {});
    page({ connect, connectWalletConnect });
    openPicker();
    fireEvent.click(wcRow());
    expect(connectWalletConnect).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe(WC_UNAVAILABLE);
    fireEvent.click(screen.getByRole("button", { name: /Browser wallet.*Installed/ }));
    expect(connect).toHaveBeenCalledWith(provider);
    vi.unstubAllGlobals();
  });
  it("with a project id it calls the WalletConnect connector", async () => {
    vi.stubEnv("VITE_WC_PROJECT_ID", "test-project-id");
    const connectWalletConnect = vi.fn(async () => {});
    page({ connect: vi.fn(async () => {}), connectWalletConnect });
    openPicker();
    fireEvent.click(wcRow());
    await waitFor(() => expect(connectWalletConnect).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("a connector error is shown in plain words", async () => {
    vi.stubEnv("VITE_WC_PROJECT_ID", "test-project-id");
    page({ connectWalletConnect: vi.fn(async () => { throw new Error("Connection request reset. Please try again."); }) });
    openPicker();
    fireEvent.click(wcRow());
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/try again/));
  });
  it("the page has one primary connect button, not a pair", () => {
    page({});
    expect(screen.getAllByRole("button", { name: /connect/i }).map((b) => b.textContent)).toEqual(["Connect wallet"]);
    expect(screen.queryByRole("button", { name: "Use browser wallet" })).toBeNull();
  });
});

describe("walletConnectWallet", () => {
  it("opens the modal with Elysium first and returns a wallet on the injected path", async () => {
    const { walletConnectWallet, WC_CHAINS } = await import("../../src/wiring/walletconnect");
    const w = await walletConnectWallet("test-project-id");
    const o = init.mock.calls[0]![0] as { projectId: string; optionalChains: number[]; rpcMap: Record<string, string>; showQrModal: boolean; chains?: number[] };
    expect(o.projectId).toBe("test-project-id");
    expect(o.showQrModal).toBe(true);
    expect(o.chains).toBeUndefined();
    expect(o.optionalChains[0]).toBe(99901);
    expect([...o.optionalChains].sort()).toEqual([31337, 99801, 99901]);
    expect(WC_CHAINS).toEqual(o.optionalChains);
    expect(o.rpcMap["99901"]).toBe("https://rpc.elysium.kinetiq.xyz");
    expect(enable).toHaveBeenCalledTimes(1);
    expect(w.address).toBe(ACCOUNT);
    expect(await w.chainId()).toBe(99901);
    await w.signMessage("hello");
    expect(calls.find((c) => c.method === "personal_sign")?.params).toEqual([stringToHex("hello"), ACCOUNT]);
  });
  it("refuses an empty project id without loading WalletConnect", async () => {
    const { walletConnectWallet } = await import("../../src/wiring/walletconnect");
    await expect(walletConnectWallet("")).rejects.toThrow(WC_UNAVAILABLE);
    expect(init).not.toHaveBeenCalled();
  });
});
