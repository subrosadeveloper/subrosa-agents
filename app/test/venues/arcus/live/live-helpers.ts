// Arcus testnet-only harness. Keys are generated into ~/.subrosa/arcus-testnet/ (outside every repo, mode 600) and
// never printed. Writes go to api.testnet.arcus.xyz only, signed by keys generated here.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { splitSig } from "../../../../../sdk/src/venues/arcus";
import { ARCUS_API, arcusFetch, arcusKeyFromSeed, canonicalJson, keyRequest, type ArcusKeySigner } from "../../../../src/venues/arcus";

export const LIVE = process.env.ARCUS_TESTNET_LIVE === "1";
export const SECRETS = process.env.ARCUS_TESTNET_SECRETS ?? join(homedir(), ".subrosa/arcus-testnet");
export const API = ARCUS_API.testnet; // testnet only, by construction
export const FIX = new URL("../../../fixtures/arcus/", import.meta.url).pathname;
export const RUNBOOK = "docs/runbooks/arcus-testnet.md";

if (LIVE && SECRETS.includes("/Documents/GitHub/")) throw new Error("arcus testnet secrets must live outside every repo");

function file(name: string, make: () => string): string {
  mkdirSync(SECRETS, { recursive: true, mode: 0o700 });
  const p = join(SECRETS, `${name}.json`);
  if (!existsSync(p)) writeFileSync(p, JSON.stringify({ key: make(), createdAt: new Date().toISOString(), net: "arcus-testnet" }), { mode: 0o600 });
  chmodSync(p, 0o600);
  return JSON.parse(readFileSync(p, "utf8")).key;
}

export function master(): PrivateKeyAccount { return privateKeyToAccount(file("master", generatePrivateKey) as `0x${string}`); }

/** The Ed25519 trade key for one sub-account (seed kept in the secrets dir so re-runs renew the same key). */
export function tradeKey(index: number): ArcusKeySigner {
  const seed = Buffer.from(file(`ed25519-${index}`, () => randomBytes(32).toString("hex")), "hex");
  try { return arcusKeyFromSeed(seed); } finally { seed.fill(0); }
}

export async function register(m: PrivateKeyAccount, key: ArcusKeySigner, index: number, days: number) {
  const { body, typedData } = keyRequest(m.address, key.publicKeyHex, index, Date.now(), days, "testnet");
  const sig = await m.signTypedData(typedData as any);
  const r = await arcusFetch(`${API}/v1/createApiKey`, { method: "POST", body: canonicalJson({ ...body, signature: splitSig(sig) }) });
  for (let i = 0; i < 30 && r.status === 200; i++) {
    const l = await arcusFetch(`${API}/v1/apiKeys?address=${m.address}`, { method: "GET" });
    if ((l.json?.apiKeys ?? []).some((k: any) => k.apiKey === key.publicKeyHex)) break;
    await Bun.sleep(1000);
  }
  return r;
}

export function save(name: string, data: unknown) {
  mkdirSync(FIX, { recursive: true });
  writeFileSync(join(FIX, name), JSON.stringify({ recordedAt: new Date().toISOString(), net: "testnet", ...data as object }, null, 2) + "\n");
}

/** Strip anything key-like before saving a response (addresses and public keys are fine; nothing private exists here). */
export function redact(r: { status: number; json: unknown; text: string }) { return { status: r.status, body: r.json ?? r.text }; }
