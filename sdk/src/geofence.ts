// One list, one place. Union of the W1 venues' restricted lists (Hyperliquid and its HIP-3 dexes trade.xyz and
// Markets by Kinetiq, and Kinetiq's Elysium) plus comprehensive-sanctions jurisdictions. Privacy must never be a way
// around a venue's geoblock. No identity is collected: this gates the app surface; deposits are screened with
// identity-free proofs (e.g. Railgun Private Proofs of Innocence). The gate never decides who may leave.
//
// Sources (Elysium port spec, 2026-11-27):
//  - venue union: US, CA, GB, CH, AE, SG
//  - sanctions: CU, IR, KP, SY, RU, BY, and UA as a whole (refresh from OFAC/UN lists before launch)
//  - kept from the pre-port list (2026-11-11): CN, VE, SD, MM. The list may only grow; removing a code is the
//    owner's decision, never a side effect of a venue change.
// UA stays closed: the sanctioned Crimea, Donetsk and Luhansk regions cannot be told apart by ISO-3166 alpha-2.
export const LIST_VERSION = "2026-11-27";

export const RESTRICTED: ReadonlySet<string> = new Set([
  "US", "CA", "GB", "CH", "AE", "SG", // venue union
  "CU", "IR", "KP", "SY", "RU", "BY", // sanctions
  "UA", // sanctioned regions (Crimea, Donetsk, Luhansk) inside one ISO code
  "CN", "VE", "SD", "MM", // closed before the port; stays closed until the owner decides otherwise
]);

// Unknown, malformed, "XX" (unknown), "T1" (Tor) and "" are all closed.
export function surfaceAllowed(countryIso2: string | undefined): boolean {
  if (typeof countryIso2 !== "string") return false;
  const c = countryIso2.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(c) || c === "XX" || c === "T1") return false;
  return !RESTRICTED.has(c);
}
