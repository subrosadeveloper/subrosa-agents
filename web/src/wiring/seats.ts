// What the enclave last answered, in this browser, about whether a master has a seat. A master with no seat gets a 401
// on every seat route (status, reduce-only), so once the enclave has said "no seat" the page stops asking for a day
// and the exit skips its reduce-only call for that account. A "no seat" answer older than a day, or a seat made in
// another browser, is learned again by asking. Only salted tags are kept (keccak256(salt || address), the salt comes
// from the in-memory root), so storage never holds a master address. Nothing here can stop a withdrawal: the exit
// reads it only to leave out a best-effort call the enclave would refuse.
import { concat, keccak256, stringToHex, type Hex } from "viem";
import { withRoot, type Master } from "./session";

export type SeatState = "seat" | "none" | "unknown";
const KEY = "subrosa.seats.v1";
export const NO_SEAT_TTL_MS = 86_400_000;
type Rec = { s: "seat" | "none"; at: number };

const tag = (m: Master): string | null => {
  try { return keccak256(concat([withRoot((root) => keccak256(concat([root, stringToHex("subrosa.seats.salt")]))), m.address.toLowerCase() as Hex])); }
  catch { return null; } // locked: no salt, nothing known
};
let mem: Record<string, Rec> = {}; // this page's copy, used when storage is blocked
function load(): Record<string, Rec> {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    if (raw == null) return { ...mem };
    const o = JSON.parse(raw);
    return o && typeof o === "object" ? { ...mem, ...o } : { ...mem };
  } catch { return { ...mem }; }
}
export const _resetSeatsForTests = () => { mem = {}; };

export function seatState(m: Master, now: number = Date.now()): SeatState {
  const t = tag(m);
  const r = t ? load()[t] : undefined;
  if (!r || (r.s !== "seat" && r.s !== "none") || typeof r.at !== "number") return "unknown";
  if (r.s === "none" && now - r.at > NO_SEAT_TTL_MS) return "unknown";
  return r.s;
}

export function noteSeat(m: Master, s: "seat" | "none", now: number = Date.now()): void {
  const t = tag(m);
  if (!t) return;
  const all = load();
  if (all[t]?.s === s && s === "seat") return;
  all[t] = { s, at: now };
  mem[t] = all[t];
  try { globalThis.localStorage?.setItem(KEY, JSON.stringify(all)); } catch { /* storage blocked: ask again next time */ }
}

/** The page asks the enclave for an account's status unless it already said there is no seat. Account 1 is always
 *  asked: its answer is what the page shows as the state of the service. */
export const shouldAskStatus = (m: Master, now: number = Date.now()): boolean => m.index === 0 || seatState(m, now) !== "none";
