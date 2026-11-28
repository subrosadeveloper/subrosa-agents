// WalletConnect on /connect: with a Reown project id the button opens WalletConnect; without one it says so and the
// browser wallet still works. The WalletConnect provider is EIP-1193, so the wallet it gives follows the injected path.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stringToHex } from "viem";
import { App } from "../../src/App";
import { mocks } from "../../src/mocks";
import { ActionsContext, type Actions } from "../../src/wiring/actions";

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

afterEach(() => { cleanup(); vi.unstubAllEnvs(); init.mockClear(); enable.mockClear(); calls.length = 0; });

function page(actions: Partial<Actions>) {
  render(<MemoryRouter initialEntries={["/connect"]}><ActionsContext.Provider value={actions as Actions}><App state={mocks.disconnected} /></ActionsContext.Provider></MemoryRouter>);
}

describe("WalletConnect button", () => {
  it("with no project id it shows a clear message and calls no connector", () => {
    vi.stubEnv("VITE_WC_PROJECT_ID", "");
    const connectWalletConnect = vi.fn(async () => {});
    const connect = vi.fn(async () => {});
    page({ connect, connectWalletConnect });
    fireEvent.click(screen.getByRole("button", { name: "Connect with WalletConnect" }));
    expect(connectWalletConnect).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("WalletConnect is not set up in this build. Use a browser wallet.");
    // the browser wallet still works
    fireEvent.click(screen.getByRole("button", { name: "Use browser wallet" }));
    expect(connect).toHaveBeenCalledTimes(1);
  });
  it("with a project id it calls the WalletConnect connector", async () => {
    vi.stubEnv("VITE_WC_PROJECT_ID", "test-project-id");
    const connectWalletConnect = vi.fn(async () => {});
    page({ connect: vi.fn(async () => {}), connectWalletConnect });
    fireEvent.click(screen.getByRole("button", { name: "Connect with WalletConnect" }));
    await waitFor(() => expect(connectWalletConnect).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("a connector error is shown in plain words", async () => {
    vi.stubEnv("VITE_WC_PROJECT_ID", "test-project-id");
    page({ connectWalletConnect: vi.fn(async () => { throw new Error("Connection request reset. Please try again."); }) });
    fireEvent.click(screen.getByRole("button", { name: "Connect with WalletConnect" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/try again/));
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
    await expect(walletConnectWallet("")).rejects.toThrow(/not set up/);
    expect(init).not.toHaveBeenCalled();
  });
});
