// Registered holders. The web app (14b) registers, per master: the holder's own label, the receipt secret
// (accountTag preimage, derive.ts receiptSecret) and the statementKeyPair public key. Kept sealed in the enclave.
import { createPublicKey } from "node:crypto";
import type { Sealer } from "../enclave/sealer";
import { fromUtf8, utf8 } from "../enclave/sealer";
import type { Hex } from "./types";

export interface Holder { masterId: string; label: string; secret: Hex; statementPublicKey: string; venues: string[] }
const NAME = "statements/holders";

export class HolderError extends Error {}

export function checkHolder(h: Holder): void {
  if (!/^0x[0-9a-fA-F]{64}$/.test(h.secret)) throw new HolderError("secret must be 32 bytes hex");
  let ok = false;
  try { ok = createPublicKey({ key: Buffer.from(h.statementPublicKey, "base64"), format: "der", type: "spki" }).asymmetricKeyType === "x25519"; } catch {}
  if (!ok) throw new HolderError("statement key must be an X25519 SPKI public key");
  if (!h.masterId || typeof h.label !== "string" || h.label.length > 64) throw new HolderError("bad master or label");
}

export class HolderRegistry {
  constructor(private sealer: Sealer) {}
  async list(): Promise<Holder[]> {
    return (await this.sealer.has(NAME)) ? JSON.parse(fromUtf8(await this.sealer.unseal(NAME))) : [];
  }
  async register(h: Holder): Promise<void> {
    checkHolder(h);
    const all = (await this.list()).filter((x) => x.masterId.toLowerCase() !== h.masterId.toLowerCase());
    all.push({ ...h, venues: [...h.venues] });
    await this.sealer.seal(NAME, utf8(JSON.stringify(all)));
  }
}
