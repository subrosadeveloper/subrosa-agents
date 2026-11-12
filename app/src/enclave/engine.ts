// The pure decision step the runner logs and replay re-runs: gates -> sdk dispose -> sdk plan.
// Nothing here reads a clock, a random source or the network; same inputs give byte-identical outputs (R4).
import { createHmac } from "node:crypto";
import { dispose, type BookState, type Decision, type Intent, type PolicyConfig } from "../../../sdk/src/policy";
import { plan, type Child, type SliceConfig } from "../../../sdk/src/exec";
import { regime } from "../../../sdk/src/calendar";
import { canon, sha256Hex, utcDay } from "./canon";

export interface Gates {
  kill: boolean; //       global, operator per-master, or the user's own brake (D17)
  keyExpired: boolean; // the venue's agent key is expired or missing (R3)
  readFailed: boolean; // venue mark or position read failed this tick
  clockSkew: boolean; //  |venue time - now| > 5 s
}
export const NO_GATES: Gates = { kill: false, keyExpired: false, readFailed: false, clockSkew: false };

export type SliceParams = Omit<SliceConfig, "seed" | "venues" | "accounts">;
export interface EngineConfig { policy: PolicyConfig; slice: SliceParams }

export const configHash = (c: EngineConfig): `0x${string}` => sha256Hex(canon(c));

/** Gate order: an expired key cannot sign anything; the other gates stop new risk only. Exits pass. */
export function decide(intent: Intent, book: BookState, cfg: EngineConfig, nowMs: number, g: Gates): Decision {
  const reject = (why: string): Decision => ({ action: "reject", notionalUsd: 0, leverage: 0, regime: regime(nowMs), reasons: [why] });
  if (g.keyExpired) return reject("key_expired");
  if (!intent.reduceOnly) {
    if (g.kill) return reject("kill_switch");
    if (g.readFailed) return reject("venue_read_failed");
    if (g.clockSkew) return reject("clock_skew");
  }
  return dispose(intent, book, cfg.policy, nowMs);
}

/** seed = HMAC(sealedSeedKey, masterId|day): unpredictable from outside, fixed for audit. */
export function sliceSeed(seedKey: Uint8Array, masterId: string, nowMs: number): string {
  return createHmac("sha256", seedKey).update(`${masterId.toLowerCase()}|${utcDay(nowMs)}`).digest("hex");
}
export const seedCommit = (seed: string): `0x${string}` => sha256Hex(`slice-seed|${seed}`);

/** Children for an allowed or clipped decision. Every child stays on the intent's venue and the master's account. */
export function childrenFor(d: Decision, intent: Intent, cfg: EngineConfig, seed: string, masterId: string, nowMs: number): Child[] {
  if ((d.action !== "allow" && d.action !== "clip") || !(d.notionalUsd > 0)) return [];
  return plan(d.notionalUsd, { ...cfg.slice, seed, venues: [{ id: intent.venue, weight: 1, maxUsd: d.notionalUsd }], accounts: [masterId.toLowerCase()] }, nowMs);
}
