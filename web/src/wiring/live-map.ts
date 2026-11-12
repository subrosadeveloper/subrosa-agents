// Pure mapping from the services' and the chain's answers to the page state (todo 29). No I/O here, so every rule is
// testable without a wallet, a chain or a service.
import type { Statement, VenueKey } from "../types";

export interface StatusKey { venue: string; state: "pending" | "active" | "expired"; validUntilMs: number | null; expiresSoon: boolean }

const VENUE_NAME: Record<string, VenueKey["venue"]> = { "hl-tradexyz": "Hyperliquid (trade.xyz)", arcus: "Arcus" };

/** Every key the enclave holds for this account; rhc-spot is a vault policy agent, not a venue key, and is not listed. */
export function keysFromStatus(account: number, keys: StatusKey[] | undefined): VenueKey[] {
  const out: VenueKey[] = [];
  for (const k of keys ?? []) {
    const venue = VENUE_NAME[k.venue];
    if (!venue) continue;
    out.push({ id: `${account}-${k.venue}`, venue, account, scope: "", expiresAtMs: k.state === "pending" ? null : k.validUntilMs, status: k.state, expiresSoon: k.expiresSoon });
  }
  return out;
}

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
