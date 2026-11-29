// The pure decision step the runner logs and replay re-runs: gates -> sdk dispose -> sdk plan.
// Nothing here reads a clock, a random source or the network; same inputs give byte-identical outputs (R4).
import { createHmac } from "node:crypto";
import { dispose, listingRejection, type BookState, type Decision, type Intent, type PolicyConfig, type VenueId } from "../../../sdk/src/policy";
import { plan, type Child, type SliceConfig, type VenueLeg } from "../../../sdk/src/exec";
import { routeOf, type Network, type PerpVenue } from "../mandate/markets";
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
/** venues: the slicer's weighted venue legs with per-venue capacity (Backend §6 "weighted draw across venues"). */
export interface EngineConfig { policy: PolicyConfig; slice: SliceParams; venues?: VenueLeg[] }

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

/** The venue legs a new-risk parent may be spread over: every configured leg that lists the intent's market on this
 *  network, passes the same id allow-list as the intent, and is usable now (key live, book read). Undefined = stay on
 *  the intent's venue: reduce-only (a close must hit the venue that holds the position), fewer than two legs, or not
 *  enough capacity for the parent. The runner logs the legs so replay re-plans the same children. */
export function venueLegs(d: Decision, intent: Intent, cfg: EngineConfig, network: Network, usable: (v: VenueId) => boolean): VenueLeg[] | undefined {
  if (intent.reduceOnly || !cfg.venues?.length) return undefined;
  const legs = cfg.venues.filter((l) => {
    if (!cfg.policy.venues.includes(l.id) || !usable(l.id) || l.id === "elysium-spot") return false;
    const route = routeOf(network, l.id as PerpVenue, intent.market);
    return route !== undefined && listingRejection(cfg.policy, l.id, intent.market, route) === null;
  });
  if (legs.length < 2 || !legs.some((l) => l.id === intent.venue)) return undefined;
  const capC = legs.reduce((a, l) => a + Math.round(l.maxUsd * 100), 0);
  return capC >= Math.round(d.notionalUsd * 100) ? legs : undefined;
}

/** Children for an allowed or clipped decision, on the master's account. With legs, a weighted draw across them
 *  (per-venue capacity, children sum to the parent to the cent); without, every child stays on the intent's venue. */
export function childrenFor(d: Decision, intent: Intent, cfg: EngineConfig, seed: string, masterId: string, nowMs: number, legs?: VenueLeg[]): Child[] {
  if ((d.action !== "allow" && d.action !== "clip") || !(d.notionalUsd > 0)) return [];
  const venues = legs?.length && !intent.reduceOnly ? legs : [{ id: intent.venue, weight: 1, maxUsd: d.notionalUsd }];
  return plan(d.notionalUsd, { ...cfg.slice, seed, venues, accounts: [masterId.toLowerCase()] }, nowMs);
}
