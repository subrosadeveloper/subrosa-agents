// The holder's statement key: X25519, derived from the same wallet root as the masters (derive.ts), so nothing extra is
// stored and any device that can re-sign DERIVE_MESSAGE can open its statements. The web app registers the public half
// with the enclave; the private half never leaves the holder.
// private scalar = keccak256("statement/v1" ‖ root ‖ uint32 index), wrapped in PKCS8; keys are base64 DER as in receipts.ts.
import { concat, keccak256, toHex, type Hex } from "viem";
import { createPrivateKey, createPublicKey } from "node:crypto";

export const STATEMENT_KEY_PKCS8_PREFIX = "302e020100300506032b656e04220420";

export function statementScalar(root: Hex, index: number): Hex {
  if (!/^0x[0-9a-fA-F]{64}$/.test(root)) throw new Error("root must be 32 bytes hex");
  if (!Number.isInteger(index) || index < 0 || index > 0xffffffff) throw new Error("index must be a uint32");
  return keccak256(concat([toHex("statement/v1"), root, toHex(index, { size: 4 })]));
}

export function statementKeyPair(root: Hex, index: number): { publicKey: string; privateKey: string } {
  const der = Buffer.from(STATEMENT_KEY_PKCS8_PREFIX + statementScalar(root, index).slice(2), "hex");
  const priv = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  const pub = createPublicKey(priv).export({ type: "spki", format: "der" });
  return { publicKey: Buffer.from(pub).toString("base64"), privateKey: der.toString("base64") };
}
