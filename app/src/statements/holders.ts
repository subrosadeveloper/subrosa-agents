// Registered holders. Per master: the holder's own label, the account tag (keccak256 of the receipt secret, Backend §7
// "accountTag = keccak256(receiptSecret)"; the public route register.ts takes the tag only, never the secret) and the
// statementKeyPair public key. A holder made before the route may carry the secret instead. Kept sealed in the
// enclave. `at` is the signed timestamp of the registration that wrote the record (replay floor, register.ts).
import { createPublicKey } from "node:crypto";
import type { Sealer } from "../enclave/sealer";
import { fromUtf8, utf8 } from "../enclave/sealer";
import { accountTag } from "../../../sdk/src/receipts";
import type { Hex } from "./types";

export interface Holder { masterId: string; label: string; secret?: Hex; tag?: Hex; statementPublicKey: string; venues: string[]; at?: number }
/** A hard bound on the sealed list (one leaf and one venue read per holder per day). */
export const MAX_HOLDERS = 20_000;
const NAME = "statements/holders";

export class HolderError extends Error {}

export function checkHolder(h: Holder): void {
  const b32 = (x: unknown) => typeof x === "string" && /^0x[0-9a-fA-F]{64}$/.test(x);
  if ((h.secret === undefined) === (h.tag === undefined)) throw new HolderError("exactly one of secret or tag");
  if (h.secret !== undefined && !b32(h.secret)) throw new HolderError("secret must be 32 bytes hex");
  if (h.tag !== undefined && (!b32(h.tag) || /^0x0{64}$/.test(h.tag))) throw new HolderError("tag must be 32 bytes hex");
  let ok = false;
  try { ok = createPublicKey({ key: Buffer.from(h.statementPublicKey, "base64"), format: "der", type: "spki" }).asymmetricKeyType === "x25519"; } catch {}
  if (!ok) throw new HolderError("statement key must be an X25519 SPKI public key");
  if (!h.masterId || typeof h.label !== "string" || h.label.length > 64) throw new HolderError("bad master or label");
}

/** The leaf's account tag (Backend §7): the registered tag, or keccak256 of a legacy record's secret. */
export const tagOf = (h: Pick<Holder, "secret" | "tag">): Hex => (h.tag ? (h.tag.toLowerCase() as Hex) : accountTag(h.secret!));

export class HolderRegistry {
  constructor(private sealer: Sealer) {}
  async list(): Promise<Holder[]> {
    return (await this.sealer.has(NAME)) ? JSON.parse(fromUtf8(await this.sealer.unseal(NAME))) : [];
  }
  async get(masterId: string): Promise<Holder | null> {
    return (await this.list()).find((x) => x.masterId.toLowerCase() === masterId.toLowerCase()) ?? null;
  }
  async register(h: Holder): Promise<void> {
    checkHolder(h);
    const all = (await this.list()).filter((x) => x.masterId.toLowerCase() !== h.masterId.toLowerCase());
    if (all.length >= MAX_HOLDERS) throw new HolderError("holder list full");
    const tag = tagOf(h);
    if (all.some((x) => tagOf(x) === tag)) throw new HolderError("tag already registered"); // one leaf per tag (build.ts)
    all.push({ ...h, venues: [...h.venues] });
    await this.sealer.seal(NAME, utf8(JSON.stringify(all)));
  }
}
