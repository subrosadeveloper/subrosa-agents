// One list, one place. Union of the W1 venues' restricted lists (Hyperliquid and its HIP-3 dexes trade.xyz and
// Markets by Kinetiq, and Kinetiq's Elysium) plus comprehensive-sanctions jurisdictions. Privacy must never be a way
// around a venue's geoblock. No identity is collected: this gates the app surface; deposits are screened with
// identity-free proofs (e.g. Railgun Private Proofs of Innocence). The gate never decides who may leave.
//
// Sources: Backend B:236 "Surface follows the union of venue lists: US, CA, GB, CH, AE, SG, plus sanctioned regions
// (refreshed before launch)"; Overview O:140. The sanctions codes are the delivered kit's list (sdk/src/geofence.ts in
// the kit): CU, IR, KP, SY, RU, BY. Refresh from the OFAC/UN lists before launch (an open owner question).
export const LIST_VERSION = "2026-11-29";

export const RESTRICTED: ReadonlySet<string> = new Set([
  "US", "CA", "GB", "CH", "AE", "SG", // venue union
  "CU", "IR", "KP", "SY", "RU", "BY", // sanctions (kit list; refresh before launch)
]);

// Unknown, malformed, "XX" (unknown), "T1" (Tor) and "" are all closed.
export function surfaceAllowed(countryIso2: string | undefined): boolean {
  if (typeof countryIso2 !== "string") return false;
  const c = countryIso2.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(c) || c === "XX" || c === "T1") return false;
  return !RESTRICTED.has(c);
}
