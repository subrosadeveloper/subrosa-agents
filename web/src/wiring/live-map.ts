// Pure mapping from the services' and the chain's answers to the page state (todo 29). No I/O here, so every rule is
// testable without a wallet, a chain or a service.
import type { Position, ServiceState, Statement, VenueKey } from "../types";

export interface StatusKey { venue: string; state: "pending" | "active" | "expired"; validUntilMs: number | null; expiresSoon: boolean }

// One agent key covers the whole Hyperliquid account (core, trade.xyz and Kinetiq dexes): every sdk Hyperliquid venue id
// lands on the one Hyperliquid card.
const VENUE_NAME: Record<string, VenueKey["venue"]> = { "hl-core": "Hyperliquid", "hl-tradexyz": "Hyperliquid", "hl-kinetiq": "Hyperliquid" };
const RANK: Record<StatusKey["state"], number> = { active: 2, pending: 1, expired: 0 };

/** Every key the enclave holds for this account, one per card; a vault policy agent is not a venue key and is not
 *  listed. When several venue ids land on one card, the most usable key is shown (active, then pending, then expired;
 *  then the later expiry). */
export function keysFromStatus(account: number, keys: StatusKey[] | undefined): VenueKey[] {
  const best = new Map<VenueKey["venue"], StatusKey>();
  for (const k of keys ?? []) {
    const venue = VENUE_NAME[k.venue];
    if (!venue) continue;
    const had = best.get(venue);
    if (!had || RANK[k.state] > RANK[had.state] || (RANK[k.state] === RANK[had.state] && (k.validUntilMs ?? 0) > (had.validUntilMs ?? 0))) best.set(venue, k);
  }
  return [...best].map(([venue, k]) => ({ id: `${account}-hl`, venue, account, scope: "", expiresAtMs: k.state === "pending" ? null : k.validUntilMs, status: k.state, expiresSoon: k.expiresSoon }));
}

/** The service's answer to a status or approval call, as a state the pages can say in plain words. `status` is the
 *  HTTP status (null: no answer at all), `code` the error code beside it. */
export function serviceStateOf(status: number | null, code?: string): ServiceState {
  if (status === null) return "down";
  if (status >= 200 && status < 300) return "seat";
  if (status === 401) return "none"; // a master with no seat is answered 401 on every route but the two approval calls
  if (status === 503 && code === "at_capacity") return "full";
  if (status === 429) return "busy";
  return "down";
}
/** One sentence per state. Used by Status and Agents; nothing here promises an outcome. */
export const SERVICE_COPY: Record<ServiceState, string> = {
  seat: "This account has a place on the service. Its brake and status requests are counted against its own allowance only.",
  none: "No place yet. An account gets one when a venue accepts its agent key.",
  full: "The service is full, so it cannot take a new account right now. Nothing was approved or stored. Accounts that already have a place are unaffected, and Exit does not depend on this.",
  busy: "The service is holding back new accounts for a moment. Nothing was approved or stored. Try again in a minute. Exit does not depend on this.",
  down: "The service did not answer. Exit does not depend on it.",
};

export interface CheckedStatement { day: string; proofOk: boolean }

/** The newest five posted epochs. A posted epoch is not "waiting": until it is read here it is "not checked yet"; once
 *  decrypted, it carries its day and whether its proof matched the root on chain. */
export function statementRows(latest: number, checked: Record<number, CheckedStatement>): Statement[] {
  const out: Statement[] = [];
  for (let e = latest; e > Math.max(0, latest - 5); e--) {
    const c = checked[e];
    out.push({ epoch: e, period: c ? c.day : "not read yet", proof: c ? (c.proofOk ? "verified" : "failed") : "pending", encrypted: true });
  }
  return out;
}

/** The enclave status `positions`: signed USD notional per market across the account's venues (a short is negative).
 *  Zero entries are closed positions and are not listed. */
export function positionsFromStatus(p: Record<string, number> | undefined): Position[] {
  const out: Position[] = [];
  for (const [market, usd] of Object.entries(p ?? {})) {
    if (typeof usd !== "number" || !Number.isFinite(usd) || usd === 0) continue;
    const n = Math.abs(usd).toLocaleString("en-US", { maximumFractionDigits: 2 });
    out.push({ market, side: usd < 0 ? "short" : "long", notional: `${n} USDC`, venue: "Hyperliquid" });
  }
  return out;
}

/** The enclave status `nextRunAt` (ms) as a UTC time, or null when nothing is scheduled. */
export function nextRunText(atMs: number | null | undefined): string | null {
  if (typeof atMs !== "number" || !Number.isFinite(atMs) || atMs <= 0) return null;
  const iso = new Date(atMs).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}
