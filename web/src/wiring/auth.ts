// Enclave auth (seats). A master that has a seat is authenticated by the request MAC alone:
//   x-subrosa-mac = HMAC-SHA256(reqKey, requestMacMessage(method, path, sha256(body), ts, epoch)), with x-subrosa-ts
//   and x-subrosa-epoch. The epoch comes from the enclave (the activation's answer, or a 401 stale_ts); it lives in
//   this module's memory only.
// A master with no seat can call two routes, POST /agents and POST /agents/active, and those alone are signed by the
// MASTER key (EIP-191, x-subrosa-sig). The page signs them only while it has no epoch for that master.
// A 401 stale_ts (after an enclave restart, or a slow clock) carries the enclave's time, epoch and floor: the call
// is sent once more with those. The wallet address is never sent; only the master address appears (in the path).
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { REQUEST_EPOCH_UNKNOWN, newcomerSignMessage, requestMacMessage } from "../../../sdk/src/derive";
import { currentMasters, masterSigner, requestMacFor, subscribeSession, type Master } from "./session";
import { service } from "./env";
import { noteSeat } from "./seats";
import { REGION_REFUSAL, isRegionRefusal } from "./region";

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, readonly body?: unknown, text?: string) { super(text ?? `${code} (${status})`); }
}

export const sha256Hex = (s: string): `0x${string}` => `0x${bytesToHex(sha256(utf8ToBytes(s)))}`;

/** What the enclave last told this page about a master: the epoch to name and the floor a timestamp must pass. */
interface Known { epoch?: string; minTs: number; lastTs: number }
const known = new Map<string, Known>();
let skewMs = 0; // enclave time minus this clock, taken from a stale_ts answer when they are far apart
const SKEW_MIN_MS = 30_000;
subscribeSession(() => { if (!currentMasters().length) { known.clear(); skewMs = 0; } }); // lock forgets it
export const _resetEnclaveForTests = () => { known.clear(); skewMs = 0; };
/** True once the enclave has named an epoch for this master: it has a seat there, as far as this page knows. */
export const hasSeat = (m: Master): boolean => !!known.get(m.address.toLowerCase())?.epoch;

const AGENTS_RE = /\/agents(\/active)?$/;

export async function enclaveCall<T>(m: Master, method: "GET" | "POST", path: string, body?: unknown, now: () => number = Date.now): Promise<T> {
  const raw = method === "GET" ? "" : JSON.stringify(body ?? {});
  const bodyHash = sha256Hex(raw), id = m.address.toLowerCase();
  const agents = method === "POST" && AGENTS_RE.test(path);
  let staleRetried = false, signRetried = false;
  for (;;) {
    let k = known.get(id);
    if (!k) known.set(id, (k = { minTs: 0, lastTs: 0 }));
    // strictly increasing per master, so two calls in one millisecond are never one MAC
    const ts = Math.max(now() + skewMs, k.minTs + 1, k.lastTs + 1);
    k.lastTs = ts;
    const epoch = k.epoch ?? REQUEST_EPOCH_UNKNOWN;
    const headers: Record<string, string> = { "x-subrosa-ts": String(ts), "x-subrosa-epoch": epoch, "x-subrosa-mac": requestMacFor(m, requestMacMessage(method, path, bodyHash, ts, epoch)) };
    // no seat known: on the two agents routes the master's signature is what a newcomer is judged by
    const signed = agents && (!k.epoch || signRetried);
    if (signed) headers["x-subrosa-sig"] = (await masterSigner(m).signMessage({ message: newcomerSignMessage("POST", path, bodyHash, ts) })).toLowerCase();
    if (method === "POST") headers["content-type"] = "application/json";
    const res = await fetch(`${service("enclave")}${path}`, { method, headers, ...(method === "POST" ? { body: raw } : {}), credentials: "omit", referrerPolicy: "no-referrer" });
    const j = (await res.json().catch(() => ({}))) as { error?: string; code?: string; epoch?: unknown; after?: unknown; now?: unknown };
    if (res.ok) {
      if (typeof j.epoch === "string") k.epoch = j.epoch; // the activation's answer
      noteSeat(m, "seat");
      return j as T;
    }
    if (res.status === 401 && j.error === "stale_ts") {
      // a new epoch: nothing sent before can collide with what is sent now (the MAC binds the epoch), so the
      // timestamps may start again from the enclave's time, also when that is behind what this page stamped before
      if (typeof j.epoch === "string") { if (j.epoch !== k.epoch) k.lastTs = 0; k.epoch = j.epoch; }
      if (typeof j.after === "number" && Number.isFinite(j.after)) k.minTs = Math.max(k.minTs, j.after);
      if (typeof j.now === "number" && Number.isFinite(j.now)) { const d = j.now - now(); skewMs = Math.abs(d) > SKEW_MIN_MS ? d : 0; }
      if (!staleRetried) { staleRetried = true; continue; }
    } else if (res.status === 401 && agents && !signed && !signRetried) {
      // the seat this page knew is gone (reaped): ask again as a master with no seat
      k.epoch = undefined; signRetried = true;
      continue;
    }
    // a seat route refused with no seat: remember it, so the page stops asking (seats.ts)
    if (res.status === 401 && !agents && j.error === "unauthorized") noteSeat(m, "none");
    // spec B§10: the region gate's 403 {allowed:false} carries no code; say it plainly, never "error (403)"
    if (isRegionRefusal(res.status, j)) throw new ApiError(403, "region", j, REGION_REFUSAL);
    // on the agents routes the venue's own code sits beside the error; everywhere else `error` is the code
    throw new ApiError(res.status, j.error ?? j.code ?? "error", j);
  }
}
