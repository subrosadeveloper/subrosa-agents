// Arcus endpoints and constants. Facts verified 2026-11-11 against docs.arcus.xyz and GET /v1/markets
// (recorded in docs/research/chain-facts.md). The testnet BridgeVault rotates on every reset and is never hardcoded.
export type ArcusNet = "mainnet" | "testnet";

export const ARCUS_API: Record<ArcusNet, string> = { mainnet: "https://api.arcus.xyz", testnet: "https://api.testnet.arcus.xyz" };
export const ARCUS_CHAIN_ID: Record<ArcusNet, 4663 | 46630> = { mainnet: 4663, testnet: 46630 };
export const ARCUS_DOCS_WITHDRAW = "https://docs.arcus.xyz/api-reference/exchange/submit-withdrawal.md";

export const MAX_SUBACCOUNT = 9;
export const ALL_SUBACCOUNTS = 255; // never used by Subrosa
export const MAX_KEY_DAYS = 30; // agentKeyDays.arcus (Arcus allows 180)
export const MIN_KEY_DAYS = 1;  // Arcus rejects validUntil < now + 1 day
export const DAY_MS = 86_400_000;
/** Every order needs goodTilTime at least one month ahead (replay protection, even on IOC). 40 days. */
export const GOOD_TIL_US = 40n * 86_400n * 1_000_000n;

/** D28: Subrosa index symbols map to Arcus ETF perps (no index perp on Arcus). Ids are the same on both nets. */
export const ARCUS_MARKET_ALIASES: Record<string, string> = { SPX: "SPY-USD", NDX: "QQQ-USD" };
export const ARCUS_MARKET_IDS: Record<string, number> = {
  "SPY-USD": 23, "QQQ-USD": 24, "GOOGL-USD": 14, "META-USD": 15, "NVDA-USD": 28, "TSLA-USD": 29, "AAPL-USD": 30, "AMZN-USD": 31, "MSFT-USD": 32,
};

export function marketSymbol(m: string): string {
  const up = m.toUpperCase();
  if (ARCUS_MARKET_ALIASES[up]) return ARCUS_MARKET_ALIASES[up];
  return up.endsWith("-USD") ? up : `${up}-USD`;
}

export function assertAccountIndex(i: unknown): asserts i is number {
  if (typeof i !== "number" || !Number.isInteger(i) || i < 0 || i > MAX_SUBACCOUNT)
    throw new Error(`arcus accountIndex must be an integer 0-${MAX_SUBACCOUNT}; got ${String(i)} (255 = all sub-accounts is never allowed)`);
}
