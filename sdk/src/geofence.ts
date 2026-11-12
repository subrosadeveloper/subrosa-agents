// One list, one place. Union of the venues' restricted lists (Stock Tokens, Lighter, Arcus, trade.xyz) plus
// comprehensive-sanctions jurisdictions. Privacy must never be a way around a venue's geoblock.
// No identity is collected: this gates the app surface; deposits are screened with identity-free proofs
// (e.g. Railgun Private Proofs of Innocence). The gate never decides who may leave.
//
// Sources (D24, venues.md section 7, 2026-11-11):
//  - spec union: US, CA, GB, CH, AE, SG
//  - Lighter terms add: CN, UA, VE, SD, MM (plus CU, IR, KP, RU, BY, SY already listed)
//  - sanctions: CU, IR, KP, SY, RU, BY
// UA is closed as a whole: Crimea, Donetsk and Luhansk cannot be told apart by ISO-3166 alpha-2.
export const LIST_VERSION = "2026-11-11";

export const RESTRICTED: ReadonlySet<string> = new Set([
  "US", "CA", "GB", "CH", "AE", "SG", // spec union
  "CU", "IR", "KP", "SY", "RU", "BY", // sanctions (refresh from OFAC/UN lists before launch)
  "CN", "UA", "VE", "SD", "MM", // added from Lighter's terms (stricter is safer)
]);

// Unknown, malformed, "XX" (unknown), "T1" (Tor) and "" are all closed.
export function surfaceAllowed(countryIso2: string | undefined): boolean {
  if (typeof countryIso2 !== "string") return false;
  const c = countryIso2.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(c) || c === "XX" || c === "T1") return false;
  return !RESTRICTED.has(c);
}
