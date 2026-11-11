// Union of the venues' restricted lists (Stock Tokens, Lighter via Robinhood Wallet, Arcus, trade.xyz) plus
// comprehensive-sanctions jurisdictions. Privacy must never be a way around a venue's geoblock.
// No identity is collected: this gates the app surface; deposits are screened with identity-free proofs
// (e.g. Railgun Private Proofs of Innocence).
export const RESTRICTED = new Set([
  "US", "CA", "GB", "CH", "AE", "SG", // venue lists
  "CU", "IR", "KP", "SY", "RU", "BY", // sanctions (refresh from OFAC/UN lists before launch)
]);

export function surfaceAllowed(countryIso2: string | undefined): boolean {
  if (!countryIso2) return false; // unknown -> closed
  return !RESTRICTED.has(countryIso2.toUpperCase());
}
