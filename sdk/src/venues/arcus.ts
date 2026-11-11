// Arcus (Robinhood Chain RWA perps, Pyth-priced). The owner wallet registers an Ed25519 key with an expiry
// (validUntil) via EIP-712; the key can be scoped to ONE sub-account (0-9) or all (255). Orders to another
// index return 403. Revocation is signed by the wallet and needs no API key, so a lost key can still be killed.
// Whether a key can withdraw is not documented (U): treat it as able to, and fund only the scoped sub-account.
import { arcusOpen } from "../calendar";

export const ARCUS = { allSubaccounts: 255, maxSubaccount: 9, hoursEt: "04:00-20:00" } as const;

export interface ArcusKeyScope { subaccount: number; validUntilSec: number }

export function arcusScope(subaccount: number, days: number, nowSec = Math.floor(Date.now() / 1000), maxDays = 30): ArcusKeyScope {
  if (!Number.isInteger(subaccount) || subaccount < 0 || subaccount > ARCUS.maxSubaccount) throw new Error("scope to one sub-account (0-9); never 255");
  if (!(days > 0) || days > maxDays) throw new Error(`expiry must be within ${maxDays} days`);
  return { subaccount, validUntilSec: nowSec + Math.floor(days * 86400) };
}

export { arcusOpen };
