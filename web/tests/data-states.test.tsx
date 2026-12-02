// crypto-site-intake#4: every data page has loading, empty, error and offline states. The shell shows loading,
// chain-read error and offline for every page; Accounts tells "could not read" and "loading" apart from "none yet";
// the live provider sets each flag from what really happened (first read pending, vault read failed, network gone).
import { cleanup, render, screen, waitFor, act } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderAt, mocks } from "./util";
import { CHAIN_UNREAD_NOTICE, LOADING_NOTICE, OFFLINE_NOTICE } from "../src/states";
import { LiveProvider } from "../src/wiring/live";
import { clear } from "../src/wiring/session";
import { setWallet } from "../src/wiring/wallet";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); setWallet(null); });

const PAGES = ["/accounts", "/agents", "/mandate", "/fund", "/statements", "/exit", "/status", "/connect"];
const EMPTY_ACCOUNTS = "No accounts yet. Connect a wallet to derive your account.";

describe("shell states on every data page", () => {
  it("a loaded, online, readable state shows none of the three lines", () => {
    for (const p of PAGES) {
      const { container, unmount } = renderAt(p, mocks.connected);
      for (const n of [LOADING_NOTICE, CHAIN_UNREAD_NOTICE, OFFLINE_NOTICE]) expect(container.textContent, p).not.toContain(n);
      unmount();
    }
  });
  it("loading, chain error and offline each show their line", () => {
    for (const p of PAGES) {
      for (const [patch, line] of [[{ loaded: false }, LOADING_NOTICE], [{ chainUnread: true }, CHAIN_UNREAD_NOTICE], [{ online: false }, OFFLINE_NOTICE]] as const) {
        const { container, unmount } = renderAt(p, { ...mocks.connected, ...patch });
        expect(container.textContent, `${p} ${line}`).toContain(line);
        unmount();
      }
    }
  });
  it("offline replaces the loading line (a read cannot finish without a network)", () => {
    const { container } = renderAt("/status", { ...mocks.connected, loaded: false, online: false });
    expect(container.textContent).toContain(OFFLINE_NOTICE);
    expect(container.textContent).not.toContain(LOADING_NOTICE);
  });
});

describe("Accounts: error and loading are not empty", () => {
  it("none yet, loading and could-not-read each say their own thing", () => {
    const none = renderAt("/accounts", mocks.newUser);
    expect(none.container.textContent).toContain(EMPTY_ACCOUNTS);
    none.unmount();
    const loading = renderAt("/accounts", { ...mocks.newUser, loaded: false });
    expect(loading.container.textContent).not.toContain(EMPTY_ACCOUNTS);
    loading.unmount();
    const unread = renderAt("/accounts", { ...mocks.newUser, chainUnread: true });
    expect(unread.container.textContent).not.toContain(EMPTY_ACCOUNTS);
    expect(unread.container.textContent).toContain(CHAIN_UNREAD_NOTICE);
  });
});

describe("live provider sets the flags", () => {
  it("starts not loaded, then loaded; offline and back online follow the browser", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => { throw new Error("down"); });
    render(<LiveProvider render={(s) => <p data-testid="s">{`${s.loaded}|${s.online}`}</p>} />);
    expect(screen.getByTestId("s").textContent).toBe("false|true");
    await waitFor(() => expect(screen.getByTestId("s").textContent).toBe("true|true"));
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event("offline")); });
    expect(screen.getByTestId("s").textContent).toBe("true|false");
    onLine.mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event("online")); });
    await waitFor(() => expect(screen.getByTestId("s").textContent).toBe("true|true"));
  });
});
