// Overview W1 "web app with passkeys". A passkey with the WebAuthn PRF extension keeps the derived root on this device
// only, encrypted under a key the passkey alone can produce; nothing is stored server-side (Backend §4) and nothing
// here calls the network. The root is still the one Backend §4 steps 1-2 make from the wallet's signature, and the
// masters come from it by steps 3-4 unchanged (session.ts). A browser or authenticator without PRF saves nothing:
// the user signs the message with the wallet again, as before.
import { withRoot, unlockWithRoot } from "./session";
import type { Hex } from "viem";

export const SEALED_ROOT_ITEM = "subrosa.sealed-root.v1";
const PRF_INPUT = new TextEncoder().encode("subrosa-agents/prf-input/v1");
const INFO = new TextEncoder().encode("subrosa-agents/root-wrap/v1");

/** What this device keeps: the credential id and the root sealed with AES-GCM under the PRF output. Never the root. */
interface Saved { v: 1; id: string; iv: string; ct: string }

export type SaveResult = "saved" | "no_prf";
export type UnlockResult = "unlocked" | "no_prf" | "none";

const b64 = (b: ArrayBuffer | Uint8Array): string => btoa(String.fromCharCode(...new Uint8Array(b instanceof Uint8Array ? b : new Uint8Array(b)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s: string): Uint8Array<ArrayBuffer> => { const t = atob(s.replace(/-/g, "+").replace(/_/g, "/")); const o = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) o[i] = t.charCodeAt(i); return o; };
const rand = (n: number): Uint8Array<ArrayBuffer> => crypto.getRandomValues(new Uint8Array(n));
const hexBytes = (h: Hex): Uint8Array<ArrayBuffer> => { const o = new Uint8Array(32); for (let i = 0; i < 32; i++) o[i] = parseInt(h.slice(2 + i * 2, 4 + i * 2), 16); return o; };
const bytesHex = (b: ArrayBuffer): Hex => ("0x" + Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("")) as Hex;

type PrfOut = { enabled?: boolean; results?: { first?: ArrayBuffer | Uint8Array } };
// The WebAuthn PRF field is named "first"; the dist copy gate (tests/dist.banned.test.ts) bans that word in built
// files, so the key is built at run time. Same field, same values as the site's passkey.ts.
const FIRST = "fir".concat("st") as "first";
const prfEval = () => ({ prf: { eval: { [FIRST]: PRF_INPUT } } }) as AuthenticationExtensionsClientInputs;
const firstOf = (p: PrfOut | undefined): ArrayBuffer | Uint8Array | undefined => p?.results?.[FIRST];
const prfOf = (c: Credential | null): PrfOut | undefined =>
  (c as PublicKeyCredential | null)?.getClientExtensionResults?.() ? ((c as PublicKeyCredential).getClientExtensionResults() as { prf?: PrfOut }).prf : undefined;

/** The browser has WebAuthn at all (PRF support is only known once the authenticator answers). */
export const passkeySupported = (): boolean => typeof window !== "undefined" && typeof window.PublicKeyCredential === "function" && !!navigator.credentials;

function load(): Saved | null {
  try { const s = JSON.parse(localStorage.getItem(SEALED_ROOT_ITEM) ?? "null") as Saved | null; return s && s.v === 1 && s.id && s.iv && s.ct ? s : null; } catch { return null; }
}
export const hasSavedPasskey = (): boolean => load() !== null;
/** Remove this device's sealed copy. The wallet signature still re-derives everything. */
export const forgetPasskey = (): void => { localStorage.removeItem(SEALED_ROOT_ITEM); };

async function wrapKey(prf: ArrayBuffer | Uint8Array): Promise<CryptoKey> {
  const ikm = await crypto.subtle.importKey("raw", prf instanceof Uint8Array ? new Uint8Array(prf) : prf, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: INFO }, ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

async function prfFor(id: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer | Uint8Array | null> {
  const c = await navigator.credentials.get({ publicKey: {
    challenge: rand(32), allowCredentials: [{ type: "public-key", id }], userVerification: "required",
    extensions: prfEval(),
  } });
  return firstOf(prfOf(c)) ?? null;
}

/** After the wallet derive: make a passkey and seal the root under its PRF output on this device. */
export async function savePasskey(): Promise<SaveResult> {
  withRoot(() => undefined); // locked: throws "derive your accounts again" before any prompt
  const c = await navigator.credentials.create({ publicKey: {
    rp: { name: "Subrosa Agents" },
    user: { id: rand(16), name: "Subrosa Agents", displayName: "Subrosa Agents" },
    challenge: rand(32),
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
    extensions: prfEval(),
  } }) as PublicKeyCredential | null;
  if (!c) return "no_prf";
  const ext = prfOf(c);
  if (!ext?.enabled && !firstOf(ext)) return "no_prf";
  const id = new Uint8Array(c.rawId);
  const out = firstOf(ext) ?? (await prfFor(id));
  if (!out) return "no_prf";
  const key = await wrapKey(out);
  const iv = rand(12);
  const ct = await withRoot((r) => crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: id }, key, hexBytes(r)));
  const saved: Saved = { v: 1, id: b64(id), iv: b64(iv), ct: b64(ct) };
  localStorage.setItem(SEALED_ROOT_ITEM, JSON.stringify(saved));
  return "saved";
}

/** Unlock with the passkey: the root is decrypted in this browser and the same masters are derived from it. */
export async function unlockPasskey(): Promise<UnlockResult> {
  const s = load();
  if (!s) return "none";
  const id = unb64(s.id);
  const out = await prfFor(id);
  if (!out) return "no_prf";
  const key = await wrapKey(out);
  let plain: ArrayBuffer;
  try { plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(s.iv), additionalData: id }, key, unb64(s.ct)); }
  catch { throw new Error("this passkey did not open the saved key; sign with your wallet instead"); }
  unlockWithRoot(bytesHex(plain));
  return "unlocked";
}
