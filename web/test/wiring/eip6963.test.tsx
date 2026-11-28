// EIP-6963 discovery: every wallet that announces itself is listed with its name, icon and an "Installed" tag, and
// picking one connects that wallet's own provider through the injected path (no QR, no WalletConnect).
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { mocks } from "../../src/mocks";
import { ActionsContext, type Actions } from "../../src/wiring/actions";
import { discoverWallets } from "../../src/wiring/eip6963";
import { injectedWallet, type Eip1193 } from "../../src/wiring/wallet";

const ICON = "data:image/svg+xml;base64,PHN2Zy8+";
const fake = (account: string) => {
  const calls: string[] = [];
  const provider: Eip1193 = { request: async ({ method }) => { calls.push(method); if (method === "eth_requestAccounts") return [account]; if (method === "eth_chainId") return "0x1863d"; return null; } };
  return { provider, calls };
};
/** a wallet extension: answers every requestProvider with its announcement */
function announcer(uuid: string, name: string, rdns: string, provider: Eip1193, icon = ICON) {
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info: { uuid, name, icon, rdns }, provider }) }));
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
  return () => window.removeEventListener("eip6963:requestProvider", announce);
}

const offs: (() => void)[] = [];
afterEach(() => { cleanup(); while (offs.length) offs.pop()!(); vi.unstubAllGlobals(); });

describe("discoverWallets", () => {
  it("lists two announced wallets and drops a remote icon url", () => {
    const a = fake("0xa"), b = fake("0xb");
    offs.push(announcer("u-1", "MetaMask", "io.metamask", a.provider));
    offs.push(announcer("u-2", "Rabby", "io.rabby", b.provider, "https://tracker.example/icon.png"));
    const d = discoverWallets(window);
    expect(d.list().map((w) => [w.name, w.rdns, w.icon])).toEqual([["MetaMask", "io.metamask", ICON], ["Rabby", "io.rabby", ""]]);
    expect(d.list()[1]!.provider).toBe(b.provider);
    d.stop();
  });
  it("hears a wallet that announces late, and keeps one row per wallet", () => {
    const d = discoverWallets(window);
    const seen = vi.fn(); d.subscribe(seen);
    expect(d.list()).toEqual([]);
    const a = fake("0xa");
    offs.push(announcer("u-1", "MetaMask", "io.metamask", a.provider));
    window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: { info: { uuid: "u-9", name: "MetaMask", icon: ICON, rdns: "io.metamask" }, provider: a.provider } }));
    expect(d.list().map((w) => w.id)).toEqual(["u-9"]);
    expect(seen).toHaveBeenCalled();
    d.stop();
  });
  it("ignores an announcement with no provider or no name", () => {
    const d = discoverWallets(window);
    window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: { info: { uuid: "x", name: "Bad" }, provider: {} } }));
    window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: { info: { uuid: "y" }, provider: fake("0x1").provider } }));
    expect(d.list()).toEqual([]);
    d.stop();
  });
  it("falls back to window.ethereum when no wallet announces, and does not list it twice when one does", () => {
    const a = fake("0xa");
    vi.stubGlobal("ethereum", a.provider);
    const d = discoverWallets(window);
    expect(d.list().map((w) => [w.id, w.name])).toEqual([["injected", "Browser wallet"]]);
    offs.push(announcer("u-1", "MetaMask", "io.metamask", a.provider));
    expect(d.list().map((w) => w.id)).toEqual(["u-1"]);
    d.stop();
  });
});

describe("the wallet picker on /connect", () => {
  it("shows both announced wallets as Installed and picking one connects it on the injected path", async () => {
    const a = fake("0x000000000000000000000000000000000000000a"), b = fake("0x000000000000000000000000000000000000000b");
    offs.push(announcer("u-1", "MetaMask", "io.metamask", a.provider));
    offs.push(announcer("u-2", "Rabby", "io.rabby", b.provider));
    const wc = vi.fn(async () => {});
    let address = "";
    const connect = vi.fn(async (p?: Eip1193) => { address = (await injectedWallet(p)).address; });
    render(<MemoryRouter initialEntries={["/connect"]}><ActionsContext.Provider value={{ connect, connectWalletConnect: wc } as unknown as Actions}><App state={mocks.disconnected} /></ActionsContext.Provider></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
    const picker = screen.getByRole("group", { name: "Choose a wallet" });
    const rows = within(picker).getAllByRole("button").map((r) => r.textContent);
    expect(rows[0]).toBe("MetaMaskInstalled");
    expect(rows[1]).toBe("RabbyInstalled");
    expect(rows[2]).toMatch(/^.?WalletConnect/);
    expect(within(picker).getAllByText("Installed")).toHaveLength(2);
    fireEvent.click(within(picker).getByRole("button", { name: /Rabby/ }));
    await waitFor(() => expect(connect).toHaveBeenCalledWith(b.provider));
    expect(address).toBe("0x000000000000000000000000000000000000000b");
    expect(b.calls).toContain("eth_requestAccounts");
    expect(a.calls).toEqual([]);
    expect(wc).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("group", { name: "Choose a wallet" })).toBeNull());
  });
});
