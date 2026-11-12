// Arcus request signing (docs.arcus.xyz/api-reference/authentication, read 2026-11-11).
// Scheme 1 (placeOrder, cancelOrder): Ed25519 over the compact key-sorted "ordersign" payload; `ct` = X-Timestamp (ns).
// Scheme 2 (cancelAllOrders, setLeverage): Ed25519 over X-Timestamp + action + canonical_json(body). Method not signed.
// R6: only those four paths can be signed. Withdraw, transfer, key creation/revocation and every other path throw,
// so the Ed25519 key can never authorise moving funds or minting keys, even if Arcus granted it more.
import { assertAccountIndex } from "./config";

export interface ArcusKeySigner { sign(msg: Uint8Array): Uint8Array; publicKeyHex: string }

export const TYPED_PATHS = new Set(["/v1/placeOrder", "/v1/cancelOrder"]);
export const LEGACY_PATHS = new Set(["/v1/cancelAllOrders", "/v1/setLeverage"]);

export class ForbiddenArcusPathError extends Error {
  constructor(path: string) { super(`arcus: the trade key may not sign ${path} (only placeOrder, cancelOrder, cancelAllOrders, setLeverage)`); }
}

const enc = new TextEncoder();
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** Sorted keys at every depth, no whitespace (Python json.dumps(sort_keys=True, separators=(",", ":"))). */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") {
    if (typeof v === "bigint") return v.toString();
    if (typeof v === "number" && !Number.isFinite(v)) throw new Error("non-finite number");
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

export interface PlacePayload { ad: string; ai: number; c?: string; ct: bigint; g: bigint; m: number; p: bigint; q: bigint; r: 0 | 1; s: 0 | 1; t: 0 | 1 | 2 | 3 }
export interface CancelPayload { ad: string; ai: number; c?: string; ct: bigint; id?: string; m: number }

function checkClientId(c?: string) { if (c !== undefined && !/^[A-Za-z0-9_-]{1,36}$/.test(c)) throw new Error("clientId must match ^[A-Za-z0-9_-]{1,36}$"); }

/** op 1. `c` omitted when empty; address lowercased (the only case-folded field). */
export function placePayload(x: PlacePayload): string {
  assertAccountIndex(x.ai); checkClientId(x.c);
  if (x.p <= 0n || x.q <= 0n) throw new Error("p and q must be positive integers");
  const c = x.c ? `"c":${JSON.stringify(x.c)},` : "";
  return `{"ad":"${x.ad.toLowerCase()}","ai":${x.ai},${c}"ct":${x.ct},"g":${x.g},"m":${x.m},"op":1,"p":${x.p},"q":${x.q},"r":${x.r},"s":${x.s},"t":${x.t},"v":1}`;
}

/** op 2. Exactly one of id / c. */
export function cancelPayload(x: CancelPayload): string {
  assertAccountIndex(x.ai); checkClientId(x.c);
  if ((x.id ? 1 : 0) + (x.c ? 1 : 0) !== 1) throw new Error("cancel needs exactly one of id or clientId");
  const c = x.c ? `"c":${JSON.stringify(x.c)},` : "";
  const id = x.id ? `"id":${JSON.stringify(x.id)},` : "";
  return `{"ad":"${x.ad.toLowerCase()}","ai":${x.ai},${c}"ct":${x.ct},${id}"m":${x.m},"op":2,"v":1}`;
}

export function legacyMessage(nowNs: bigint, path: string, body: unknown): string {
  const action = path.split("/").pop()!;
  return `${nowNs}${action}${body === undefined ? "" : canonicalJson(body)}`;
}

/**
 * Headers for one signed request. For typed paths pass the canonical payload (from placePayload / cancelPayload); it
 * must carry the same `ct`, address and accountIndex as the body. For legacy paths the body is signed.
 */
export function signRequest(key: ArcusKeySigner, method: string, path: string, body: string, nowNs: bigint, typedPayload?: string):
  Record<"X-API-Key" | "X-Timestamp" | "X-Signature", string> {
  if (method.toUpperCase() !== "POST") throw new ForbiddenArcusPathError(`${method} ${path}`);
  const parsed = JSON.parse(body) as Record<string, unknown>;
  assertAccountIndex(parsed.accountIndex);
  let msg: string;
  if (TYPED_PATHS.has(path)) {
    if (!typedPayload) throw new Error(`${path} is signed over its typed payload`);
    const tp = JSON.parse(typedPayload) as Record<string, unknown>;
    if (!typedPayload.includes(`"ct":${nowNs},`)) throw new Error("payload ct must equal X-Timestamp");
    if (tp.ai !== parsed.accountIndex) throw new Error("payload ai must equal body accountIndex");
    if (String(tp.ad) !== String(parsed.address).toLowerCase()) throw new Error("payload ad must equal body address");
    if (tp.op !== (path === "/v1/placeOrder" ? 1 : 2)) throw new Error("payload op does not match path");
    msg = typedPayload;
  } else if (LEGACY_PATHS.has(path)) {
    msg = legacyMessage(nowNs, path, parsed);
  } else {
    throw new ForbiddenArcusPathError(path);
  }
  return { "X-API-Key": key.publicKeyHex, "X-Timestamp": nowNs.toString(), "X-Signature": hex(key.sign(enc.encode(msg))) };
}
