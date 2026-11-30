// Spec B§4 "Enclave keys": the KMS releases app keys only to an attested compose hash, and its owner is a Safe behind
// a timelock "so users see any new build before it can receive keys and can revoke first". The enclave reports the
// compose hash of the build it runs (dstack info, app/src/enclave/main.ts) on GET /v1/health; this reads it so the
// app can show it. Nothing else depends on it: an unset URL or a dead enclave only changes the line shown.
import { service } from "./env";

export type EnclaveBuildState =
  | { kind: "measured"; composeHash: string; version: string }
  | { kind: "unmeasured"; version: string }
  | { kind: "unset" }
  | { kind: "down" };

const HASH_RE = /^(0x)?[0-9a-fA-F]{64}$/;
const READ_MS = 8_000;

export async function enclaveBuild(): Promise<EnclaveBuildState> {
  let base: string;
  try { base = service("enclave"); } catch { return { kind: "unset" }; }
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), READ_MS);
  try {
    const r = await fetch(`${base}/v1/health`, { credentials: "omit", referrerPolicy: "no-referrer", signal: ac.signal });
    if (!r.ok) return { kind: "down" };
    const j = (await r.json()) as { composeHash?: unknown; version?: unknown };
    const version = typeof j.version === "string" ? j.version.slice(0, 64) : "";
    const h = typeof j.composeHash === "string" ? j.composeHash.trim() : "";
    return HASH_RE.test(h) ? { kind: "measured", composeHash: h.toLowerCase(), version } : { kind: "unmeasured", version };
  } catch { return { kind: "down" }; } finally { clearTimeout(t); }
}
