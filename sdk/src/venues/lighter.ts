// Lighter on Robinhood Chain: a separate exchange from Lighter mainnet (own accounts, keys, nonces).
// API keys are per account, index 0-254; on RH indexes 0-3 and 157 are reserved for Lighter's own apps.
// Registering a key always needs an L1 (owner wallet) signature. A key can trade, cancel, set leverage and
// trigger a *secure* withdrawal, which only pays back to the owning L1 address. Transfers to another owner,
// fast withdrawals and integrator-fee approvals need the wallet. No per-key notional limit exists, so caps
// come from funding only what the strategy may lose plus the policy gate.
export const LIGHTER_RH = {
  rest: "https://api.rh.lighter.xyz",
  orderChainId: 466324, //       signing chain id used by Lighter RH transactions (not 4663)
  settlementChainId: 4663, //    Robinhood Chain
  subAccounts: 8,
  reservedKeyIndexes: [0, 1, 2, 3, 157],
} as const;

export const LIGHTER_KEY_CAN = ["trade", "cancel", "modify", "leverage", "margin", "subAccounts", "secureWithdrawToOwner"] as const;
export const LIGHTER_KEY_CANNOT = ["transferToOtherOwner", "fastWithdraw", "approveIntegratorFee"] as const;

export function allowedKeyIndex(i: number): boolean {
  return Number.isInteger(i) && i >= 0 && i <= 254 && !(LIGHTER_RH.reservedKeyIndexes as readonly number[]).includes(i);
}

/** First free integration key index (4-156, 158-254). */
export function pickKeyIndex(used: Iterable<number>): number {
  const u = new Set(used);
  for (let i = 4; i <= 254; i++) if (allowedKeyIndex(i) && !u.has(i)) return i;
  throw new Error("no free Lighter API key index");
}
