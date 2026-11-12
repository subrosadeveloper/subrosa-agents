// Ed25519 trade keys and the master-signed createApiKey request.
// R3: the private seed leaves this module only through the caller's `seal` callback (09's sealer). The returned
// object holds a `sign` closure over a non-exportable KeyObject reference: serialising it never yields key bytes.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign as edSign, type KeyObject } from "node:crypto";
import { createApiKeyTypedData } from "../../../../sdk/src/venues/arcus";
import { ARCUS_CHAIN_ID, DAY_MS, MAX_KEY_DAYS, MIN_KEY_DAYS, assertAccountIndex, type ArcusNet } from "./config";
import type { ArcusKeySigner } from "./signing";

const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

function signerOf(priv: KeyObject): ArcusKeySigner {
  const spki = createPublicKey(priv).export({ format: "der", type: "spki" });
  const publicKeyHex = Buffer.from(spki.subarray(spki.length - 32)).toString("hex");
  const sign = (msg: Uint8Array) => new Uint8Array(edSign(null, msg, priv));
  return Object.freeze({ publicKeyHex, sign, toJSON: () => ({ publicKeyHex }) }) as ArcusKeySigner;
}

/** Fresh key per (master, sub-account). The 32-byte seed goes to `seal` and is then wiped from this side. */
export function newArcusKey(seal: (seed: Uint8Array) => void): ArcusKeySigner {
  const { privateKey } = generateKeyPairSync("ed25519");
  const der = privateKey.export({ format: "der", type: "pkcs8" });
  const seed = new Uint8Array(der.subarray(der.length - 32));
  try { seal(seed.slice()); } finally { seed.fill(0); der.fill(0); }
  return signerOf(privateKey);
}

/** 09 rebuilds the signer from the unsealed seed inside the enclave. The caller wipes its seed afterwards. */
export function arcusKeyFromSeed(seed: Uint8Array): ArcusKeySigner {
  if (seed.length !== 32) throw new Error("ed25519 seed must be 32 bytes");
  const der = Buffer.concat([PKCS8_ED25519_PREFIX, Buffer.from(seed)]);
  try { return signerOf(createPrivateKey({ key: der, format: "der", type: "pkcs8" })); } finally { der.fill(0); }
}

export const KEY_NAME_PREFIX = "sbr";

/**
 * createApiKey body + typed data for the master to sign. accountIndex 0-9 only (R1); validUntil always explicit,
 * now + days with days in [1, 30] (R2). Body is completed with `signature: splitSig(sig)` by the caller.
 */
export function keyRequest(master: `0x${string}`, pubHex: string, accountIndex: number, nowMs: number, days = MAX_KEY_DAYS,
  net: ArcusNet = "mainnet"): { body: Record<string, unknown>; typedData: ReturnType<typeof createApiKeyTypedData> } {
  assertAccountIndex(accountIndex);
  if (!/^0x[0-9a-fA-F]{40}$/.test(master)) throw new Error("master must be an address");
  if (!Number.isFinite(days) || days < MIN_KEY_DAYS || days > MAX_KEY_DAYS) throw new Error(`arcus key days must be within [${MIN_KEY_DAYS}, ${MAX_KEY_DAYS}]`);
  if (!Number.isSafeInteger(nowMs) || nowMs <= 0) throw new Error("nowMs required");
  const validUntil = nowMs + Math.floor(days * DAY_MS);
  const nonce = (BigInt(nowMs) * 1_000_000n).toString();
  const apiWalletName = `${KEY_NAME_PREFIX}-${accountIndex}-${pubHex.slice(0, 8)}`;
  const typedData = createApiKeyTypedData({ chainId: ARCUS_CHAIN_ID[net], apiWalletName, apiWalletPublicKey: pubHex, validUntilMs: validUntil,
    accountIndex, nonce, nowMs });
  return { body: { address: master, publicKey: pubHex, apiWalletName, validUntil, nonce, accountIndex }, typedData };
}
