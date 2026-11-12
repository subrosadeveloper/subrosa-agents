// Enclave auth (todo 09): EIP-191 over `${method}\n${path}\n${sha256(body)}\n${tsMs}`, signed by the MASTER key.
// Every call also carries x-subrosa-mac (todo 25). The wallet address is never sent; only the master address appears (in the path), as the enclave requires.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { masterSigner, requestMacFor, type Master } from "./session";
import { service } from "./env";

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, readonly body?: unknown) { super(`${code} (${status})`); }
}

export const sha256Hex = (s: string): `0x${string}` => `0x${bytesToHex(sha256(utf8ToBytes(s)))}`;

export async function enclaveCall<T>(m: Master, method: "GET" | "POST", path: string, body?: unknown, now: () => number = Date.now): Promise<T> {
  const raw = method === "GET" ? "" : JSON.stringify(body ?? {});
  const ts = now();
  const message = `${method}\n${path}\n${sha256Hex(raw)}\n${ts}`;
  const signature = await masterSigner(m).signMessage({ message });
  // todo 25: the request MAC lets the enclave drop junk before any recovery; the signature is still checked
  const mac = requestMacFor(m, `${message}\n${signature.toLowerCase()}`);
  const res = await fetch(`${service("enclave")}${path}`, {
    method,
    headers: { "x-subrosa-ts": String(ts), "x-subrosa-sig": signature, "x-subrosa-mac": mac, ...(method === "POST" ? { "content-type": "application/json" } : {}) },
    ...(method === "POST" ? { body: raw } : {}),
    credentials: "omit", referrerPolicy: "no-referrer",
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (j as { error?: string; code?: string }).code ?? (j as { error?: string }).error ?? "error", j);
  return j as T;
}
