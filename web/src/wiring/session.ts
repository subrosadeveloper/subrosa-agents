// R1: the root secret and every master key live in this module's closure only. Nothing here writes to localStorage,
// sessionStorage, IndexedDB, cookies or the URL, and no function returns the root or a private key: callers get a
// Master (index + address), a viem signer for it, or values derived for one purpose (statement key, receipt secret).
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { Address, Hex } from "viem";
import { DERIVE_MESSAGE, brand } from "../sdk";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { deriveMaster, receiptSecret, requestKey, rootFromSignature, subscriptionSecret } from "../../../sdk/src/derive";
import { subscriptionTagOf } from "../../../sdk/src/subscription";
import { getWallet } from "./wallet";

export interface Master { readonly index: number; readonly address: Address }

/** Strategy-account slots derived from one signature: Backend §4 "1-3 masters per user" (indexes 0-2). */
export const ACCOUNT_SLOTS = 3;

let root: Hex | null = null;
let masters: readonly Master[] = [];
const keys = new Map<string, Hex>(); // address (lowercase) -> private key; never exported
let inflight: Promise<void> | null = null;
let version = 0;

const subs = new Set<() => void>();
const emit = () => { version++; for (const f of subs) f(); };
export const subscribeSession = (f: () => void): (() => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const sessionVersion = (): number => version;
export const currentMasters = (): readonly Master[] => masters;

/** One wallet signature of DERIVE_MESSAGE per session. A second call (or a concurrent one) never prompts again. */
export function derive(): Promise<void> {
  if (root) return Promise.resolve();
  if (inflight) return inflight;
  const w = getWallet();
  if (!w) return Promise.reject(new Error("connect a wallet before this"));
  inflight = (async () => {
    const sig = await w.signMessage(DERIVE_MESSAGE(brand.name));
    install(rootFromSignature(sig));
  })().finally(() => { inflight = null; });
  return inflight;
}

/** Backend §4 steps 3-4 from a root: the same masters on every path (wallet signature or passkey unlock). */
function install(r: Hex): void {
  const list: Master[] = [];
  for (let i = 0; i < ACCOUNT_SLOTS; i++) {
    const m = deriveMaster(r, i);
    keys.set(m.address.toLowerCase(), m.privateKey);
    list.push(Object.freeze({ index: i, address: m.address }));
  }
  root = r;
  masters = Object.freeze(list);
  emit();
}

/** Passkey unlock: passkey.ts decrypts the root this device saved and hands it here; it is never returned. */
export function unlockWithRoot(r: Hex): void {
  if (!/^0x[0-9a-f]{64}$/i.test(r)) throw new Error("that saved key is not valid; sign with your wallet instead");
  install(r);
}

/** Lock: forget the root and every key. Also run on tab close. */
export function clear(): void {
  root = null; masters = []; keys.clear(); inflight = null;
  emit();
}

export function masterSigner(m: Master): PrivateKeyAccount {
  const k = keys.get(m.address.toLowerCase());
  if (!k) throw new Error("locked: derive your accounts again");
  return privateKeyToAccount(k);
}

/** Purpose-bound values derived from the root without exposing it. */
export function receiptSecretFor(m: Master): Hex {
  if (!root) throw new Error("locked: derive your accounts again");
  return receiptSecret(root, m.index);
}
/** The master's request key, sent in the body of the agent activation (never stored by the page). */
export function requestKeyFor(m: Master): Hex {
  if (!root) throw new Error("locked: derive your accounts again");
  return requestKey(root, m.index);
}
/** HMAC-SHA256 under the master's request key (lowercase hex), the enclave's x-subrosa-mac. */
export function requestMacFor(m: Master, message: string): string {
  return bytesToHex(hmac(sha256, hexToBytes(requestKeyFor(m).slice(2)), utf8ToBytes(message)));
}
/** The subscription secret (GATE2-M1): sent to the enclave, which computes the tag from it; never posted on chain,
 *  never stored here. Domain-separated from every master, receipt secret and request key. */
export function subscriptionSecretFor(): Hex {
  if (!root) throw new Error("locked: derive your accounts again");
  return subscriptionSecret(root);
}
/** The subscription's opaque tag for the SubscriptionRouter (Backend §9): keccak256 of the subscription secret, a
 *  commitment only this device can open. The Paid event names no strategy account and the tag alone grants nothing. */
export function subscriptionTag(): Hex {
  return subscriptionTagOf(subscriptionSecretFor());
}
export function withRoot<T>(fn: (root: Hex) => T): T {
  if (!root) throw new Error("locked: derive your accounts again");
  return fn(root);
}

if (typeof window !== "undefined") window.addEventListener("pagehide", clear);
