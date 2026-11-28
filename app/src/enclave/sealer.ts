// Sealed storage. In the CVM, DstackSealer derives every key from the dstack guest agent (GetKey over the guest socket),
// so keys are bound to the app measurement and never exist outside the enclave. DevSealer (sealer-dev.ts) is for local
// runs and tests only; it is deleted from the production image at build time and refuses NODE_ENV=production.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sealerEnv } from "../config";

export interface Sealer {
  /** Deterministic per (app measurement, path). */
  deriveKey(path: string): Promise<Uint8Array>;
  seal(name: string, bytes: Uint8Array): Promise<void>;
  unseal(name: string): Promise<Uint8Array>;
  /** True when a sealed blob exists under `name`. */
  has(name: string): Promise<boolean>;
  /** Deletes a sealed blob (KeyVault.forget). */
  remove(name: string): Promise<void>;
  /** Names of the sealed blobs that start with `prefix` (todo 32: the vault finds its per-master blobs with it). */
  list(prefix: string): Promise<string[]>;
  readonly kind: "dstack" | "dev" | "memory";
}

export class SealError extends Error {}

const NAME_RE = /^[a-zA-Z0-9._/-]{1,200}$/;
export function assertName(name: string): void {
  if (!NAME_RE.test(name) || name.includes("..") || name.startsWith("/")) throw new SealError(`bad sealed name`);
}

/** AES-256-GCM, 12-byte IV, AAD = context. Output: iv | ciphertext | tag. */
export function aeadSeal(key: Uint8Array, plain: Uint8Array, aad: string): Uint8Array {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return new Uint8Array(Buffer.concat([iv, ct, c.getAuthTag()]));
}

export function aeadOpen(key: Uint8Array, box: Uint8Array, aad: string): Uint8Array {
  if (box.length < 28) throw new SealError("sealed blob too short");
  const b = Buffer.from(box);
  const d = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12), { authTagLength: 16 });
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(b.subarray(b.length - 16));
  try {
    return new Uint8Array(Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]));
  } catch {
    throw new SealError("sealed blob failed authentication");
  }
}

export const hmac = (key: Uint8Array, msg: string): Uint8Array => new Uint8Array(createHmac("sha256", key).update(msg).digest());

/** File-backed sealing shared by the dstack and dev sealers: one AEAD blob per name under `<dir>/sealed/`. */
export abstract class FileSealer implements Sealer {
  abstract readonly kind: "dstack" | "dev";
  private sealKey: Uint8Array | null = null;
  constructor(protected dir: string) { mkdirSync(join(dir, "sealed"), { recursive: true, mode: 0o700 }); }
  abstract deriveKey(path: string): Promise<Uint8Array>;

  private async key(): Promise<Uint8Array> {
    if (!this.sealKey) this.sealKey = await this.deriveKey("seal/v1");
    return this.sealKey;
  }
  private file(name: string): string { assertName(name); return join(this.dir, "sealed", name.replaceAll("/", "__") + ".sealed"); }

  async seal(name: string, bytes: Uint8Array): Promise<void> {
    const f = this.file(name);
    writeFileSync(f + ".tmp", aeadSeal(await this.key(), bytes, `sealed:${name}`), { mode: 0o600 });
    renameSync(f + ".tmp", f);
  }
  async unseal(name: string): Promise<Uint8Array> {
    const f = this.file(name);
    if (!existsSync(f)) throw new SealError(`no sealed blob ${name}`);
    return aeadOpen(await this.key(), readFileSync(f), `sealed:${name}`);
  }
  async has(name: string): Promise<boolean> { return existsSync(this.file(name)); }
  async remove(name: string): Promise<void> { rmSync(this.file(name), { force: true }); }
  /** Only for prefixes whose names never hold "__" themselves (the vault's are lower-case hex after the prefix). */
  async list(prefix: string): Promise<string[]> {
    assertName(prefix);
    const p = prefix.replaceAll("/", "__"), out: string[] = [];
    for (const f of readdirSync(join(this.dir, "sealed"))) if (f.startsWith(p) && f.endsWith(".sealed")) out.push(f.slice(0, -7).replaceAll("__", "/"));
    return out;
  }
}

/**
 * dstack guest agent client. Wire protocol checked against @phala/dstack-sdk 0.5.8 (2026-11-11): POST /GetKey
 * {path, purpose, algorithm} -> {key: hex, signature_chain}, POST /Info -> {app_id, compose_hash, tcb_info, ...},
 * POST /GetQuote {report_data: hex <= 64 bytes}. Socket /var/run/dstack.sock; the simulator is reached through
 * DSTACK_SIMULATOR_ENDPOINT (a unix socket path or an http URL). Called directly: no new dependency.
 */
export class DstackClient {
  constructor(readonly endpoint: string = sealerEnv().DSTACK_SIMULATOR_ENDPOINT) {}

  async rpc(method: string, body: unknown, timeoutMs = 5000): Promise<any> {
    const http = this.endpoint.startsWith("http://") || this.endpoint.startsWith("https://");
    const url = http ? `${this.endpoint.replace(/\/$/, "")}/${method}` : `http://localhost/${method}`;
    const init: RequestInit & { unix?: string } = {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
    };
    if (!http) init.unix = this.endpoint;
    const res = await fetch(url, init);
    if (!res.ok) throw new SealError(`dstack ${method} http ${res.status}`);
    const j: any = await res.json();
    if (j && typeof j === "object" && "error" in j) throw new SealError(`dstack ${method} error`);
    return j;
  }

  async getKey(path: string, purpose = "subrosa-enclave"): Promise<Uint8Array> {
    const r = await this.rpc("GetKey", { path, purpose, algorithm: "secp256k1" });
    if (typeof r?.key !== "string" || !/^[0-9a-fA-F]{64}$/.test(r.key)) throw new SealError("dstack GetKey returned no 32-byte key");
    return new Uint8Array(Buffer.from(r.key, "hex"));
  }

  /** compose_hash is what dstack measures for the app (todo 12 puts it on ReceiptBoard as `attestation`). */
  async info(): Promise<{ appId: string; composeHash: string }> {
    const r = await this.rpc("Info", {});
    return { appId: String(r?.app_id ?? ""), composeHash: String(r?.compose_hash ?? "") };
  }

  async quote(reportData: Uint8Array): Promise<{ quote: string; eventLog: string }> {
    if (reportData.length > 64) throw new SealError("report data over 64 bytes");
    const r = await this.rpc("GetQuote", { report_data: Buffer.from(reportData).toString("hex") });
    return { quote: String(r.quote), eventLog: String(r.event_log ?? "") };
  }
}

export class DstackSealer extends FileSealer {
  readonly kind = "dstack" as const;
  constructor(dir: string, readonly client = new DstackClient()) { super(dir); }
  async deriveKey(path: string): Promise<Uint8Array> {
    if (!path) throw new SealError("empty key path");
    return this.client.getKey(path);
  }
}

/** In-memory sealer for unit tests and simulations (no disk). Keys derive from a random per-instance root. */
export class MemorySealer implements Sealer {
  readonly kind = "memory" as const;
  private root: Uint8Array;
  /** `root` fixes the derived keys (deterministic simulations); omitted, it is random per instance. */
  constructor(root?: Uint8Array) { this.root = new Uint8Array(root ?? randomBytes(32)); }
  private blobs = new Map<string, Uint8Array>();
  async deriveKey(path: string): Promise<Uint8Array> { if (!path) throw new SealError("empty key path"); return hmac(this.root, `derive|${path}`); }
  async seal(name: string, bytes: Uint8Array): Promise<void> { assertName(name); this.blobs.set(name, aeadSeal(await this.deriveKey("seal/v1"), bytes, `sealed:${name}`)); }
  async unseal(name: string): Promise<Uint8Array> {
    const b = this.blobs.get(name);
    if (!b) throw new SealError(`no sealed blob ${name}`);
    return aeadOpen(await this.deriveKey("seal/v1"), b, `sealed:${name}`);
  }
  async has(name: string): Promise<boolean> { return this.blobs.has(name); }
  async remove(name: string): Promise<void> { this.blobs.delete(name); }
  async list(prefix: string): Promise<string[]> { const out: string[] = []; for (const k of this.blobs.keys()) if (k.startsWith(prefix)) out.push(k); return out; }
}

export const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
export const fromUtf8 = (b: Uint8Array): string => new TextDecoder().decode(b);
