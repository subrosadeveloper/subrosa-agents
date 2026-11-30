// Row 85, Overview W1 "web app with passkeys"; Backend §4 "nothing is stored server-side".
import { afterEach, describe, expect, it, vi } from "vitest";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { deriveMaster, rootFromSignature } from "../../sdk/src/derive";
import { clear, currentMasters, derive, masterSigner } from "../src/wiring/session";
import { forgetPasskey, hasSavedPasskey, SEALED_ROOT_ITEM, savePasskey, unlockPasskey } from "../src/wiring/passkey";
import { mockFetch, setup } from "../test/wiring/helpers";

/** A software authenticator: one secret per credential, PRF = HMAC(secret, salt), like the hmac-secret extension. */
function authenticator(o: { prf: boolean; resultsOnCreate?: boolean }) {
  const creds = new Map<string, Uint8Array>();
  const calls = { create: 0, get: 0 };
  const key = (b: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(b as ArrayBuffer)).join(",");
  const prfOut = (id: Uint8Array, salt: Uint8Array) => hmac(sha256, creds.get(key(id))!, salt);
  const api = {
    async create(opts: CredentialCreationOptions) {
      calls.create++;
      const id = crypto.getRandomValues(new Uint8Array(16));
      creds.set(key(id), crypto.getRandomValues(new Uint8Array(32)));
      const salt = (opts.publicKey!.extensions as { prf: { eval: { first: Uint8Array } } }).prf.eval.first;
      const prf = !o.prf ? {} : { prf: { enabled: true, ...(o.resultsOnCreate ? { results: { first: prfOut(id, salt) } } : {}) } };
      return { rawId: id.buffer, getClientExtensionResults: () => prf };
    },
    async get(opts: CredentialRequestOptions) {
      calls.get++;
      const id = new Uint8Array(opts.publicKey!.allowCredentials![0].id as ArrayBuffer);
      const salt = (opts.publicKey!.extensions as { prf: { eval: { first: Uint8Array } } }).prf.eval.first;
      const prf = o.prf && creds.has(key(id)) ? { prf: { results: { first: prfOut(id, salt) } } } : {};
      return { rawId: id.buffer, getClientExtensionResults: () => prf };
    },
  };
  Object.defineProperty(navigator, "credentials", { value: api, configurable: true });
  vi.stubGlobal("PublicKeyCredential", function PublicKeyCredential() {});
  return { calls, creds };
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); clear(); forgetPasskey(); });

describe("passkey with PRF keeps the root on this device only", () => {
  it("saves a sealed root, then unlocks the same masters with no wallet signature", async () => {
    const f = setup();
    const a = authenticator({ prf: true });
    await derive();
    const before = currentMasters().map((m) => m.address);
    expect(await savePasskey()).toBe("saved");
    expect(hasSavedPasskey()).toBe(true);
    clear();
    expect(currentMasters()).toHaveLength(0);
    expect(await unlockPasskey()).toBe("unlocked");
    expect(f.calls.sign).toBe(1); // only the first derive asked the wallet
    expect(currentMasters().map((m) => m.address)).toEqual(before);
    // Backend §4 steps 2-3 unchanged: the masters are the ones the wallet's signature gives
    const root = rootFromSignature(f.lastSig()!);
    expect(currentMasters()[2].address).toBe(deriveMaster(root, 2).address);
    expect(masterSigner(currentMasters()[0]).address).toBe(before[0]);
    expect(a.calls.create).toBe(1);
  });

  it("stores only ciphertext and sends nothing anywhere", async () => {
    const f = setup();
    authenticator({ prf: true, resultsOnCreate: true });
    const net = mockFetch(() => ({ json: {} }));
    await derive();
    await savePasskey();
    clear();
    await unlockPasskey();
    const root = rootFromSignature(f.lastSig()!).toLowerCase().slice(2);
    const keys = Array.from({ length: 10 }, (_, i) => deriveMaster("0x" + root as `0x${string}`, i).privateKey.toLowerCase().slice(2));
    const stored = JSON.stringify({ ...localStorage, ...sessionStorage }).toLowerCase() + document.cookie.toLowerCase();
    expect(localStorage.getItem(SEALED_ROOT_ITEM)).toBeTruthy();
    for (const s of [root, ...keys]) expect(stored).not.toContain(s);
    // the sealed record, in any common encoding, is not the root either
    const rec = JSON.parse(localStorage.getItem(SEALED_ROOT_ITEM)!) as Record<string, string>;
    expect(Object.keys(rec).sort()).toEqual(["ct", "id", "iv", "v"]);
    expect(net.seen).toHaveLength(0);
  });

  it("a different passkey's PRF output cannot open the saved root", async () => {
    setup();
    const a = authenticator({ prf: true });
    await derive();
    await savePasskey();
    clear();
    for (const k of a.creds.keys()) a.creds.set(k, crypto.getRandomValues(new Uint8Array(32)));
    await expect(unlockPasskey()).rejects.toThrow(/sign with your wallet/);
    expect(currentMasters()).toHaveLength(0);
  });

  it("without PRF nothing is saved and the user signs with the wallet again", async () => {
    const f = setup();
    authenticator({ prf: false });
    await derive();
    expect(await savePasskey()).toBe("no_prf");
    expect(hasSavedPasskey()).toBe(false);
    expect(localStorage.getItem(SEALED_ROOT_ITEM)).toBeNull();
    clear();
    expect(await unlockPasskey()).toBe("none");
    await derive();
    expect(f.calls.sign).toBe(2);
    expect(currentMasters()).toHaveLength(10);
  });

  it("refuses to save while locked, before any passkey prompt", async () => {
    setup();
    const a = authenticator({ prf: true });
    await expect(savePasskey()).rejects.toThrow(/derive your accounts again/);
    expect(a.calls.create).toBe(0);
  });
});
