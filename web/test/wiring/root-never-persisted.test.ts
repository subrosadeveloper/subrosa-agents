// R1
import { afterEach, describe, expect, it, vi } from "vitest";
import { deriveMaster, rootFromSignature } from "../../../sdk/src/derive";
import { clear, derive, currentMasters, masterSigner } from "../../src/wiring/session";
import { setMandate } from "../../src/wiring/approvals";
import { everything, mockFetch, setup } from "./helpers";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); });

describe("R1 derive once, keep in memory", () => {
  it("signs DERIVE_MESSAGE exactly once, even for concurrent and repeated calls", async () => {
    const f = setup();
    await Promise.all([derive(), derive(), derive()]);
    await derive();
    expect(f.calls.sign).toBe(1);
    expect(currentMasters().length).toBe(3); // Backend §4: 1-3 masters per user
  });

  it("never writes the root, a key or the signature to storage, cookies or the network", async () => {
    const f = setup();
    const store = vi.spyOn(Storage.prototype, "setItem");
    const idb = vi.fn();
    vi.stubGlobal("indexedDB", { open: idb });
    const net = mockFetch(() => ({ json: { mandateHash: "0x" + "11".repeat(32) } }));
    await derive();
    const sig = f.lastSig()!;
    const root = rootFromSignature(sig);
    const m = currentMasters()[0];
    await setMandate(m, "weekend-hedge", { x: 1 });
    const secrets = [root, sig, ...Array.from({ length: 10 }, (_, i) => deriveMaster(root, i).privateKey)].map((s) => s.toLowerCase().slice(2));
    const blob = everything(net.seen) + JSON.stringify(store.mock.calls).toLowerCase() + document.cookie.toLowerCase() + location.href.toLowerCase() + JSON.stringify({ ...sessionStorage, ...localStorage }).toLowerCase();
    for (const s of secrets) expect(blob).not.toContain(s);
    expect(idb).not.toHaveBeenCalled();
    // nothing on the Master object (or its JSON) holds a key
    expect(JSON.stringify(currentMasters()).toLowerCase()).not.toContain(secrets[2]);
  });

  it("lock clears every key; signing needs a fresh derive", async () => {
    setup();
    await derive();
    const m = currentMasters()[0];
    expect(() => masterSigner(m)).not.toThrow();
    clear();
    expect(currentMasters().length).toBe(0);
    expect(() => masterSigner(m)).toThrow(/locked/);
  });
});
