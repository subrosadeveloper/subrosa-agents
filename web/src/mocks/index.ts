import type { AppState } from "../types";

export const NOW = Date.UTC(2026, 10, 11, 12, 0, 0);
const DAY = 86_400_000;

const base: AppState = {
  nowMs: NOW,
  wallet: { connected: true, address: "0x1111111111111111111111111111111111111111" },
  region: "open",
  relayer: "up",
  killSwitch: false,
  accounts: [
    { index: 0, label: "Account 1", master: "0x2222222222222222222222222222222222222222", vault: "0x3333333333333333333333333333333333333333", balances: [{ token: "USDG", amount: "1,240.55" }] },
    { index: 1, label: "Account 2", master: "0x4444444444444444444444444444444444444444", vault: "0x5555555555555555555555555555555555555555", balances: [{ token: "USDG", amount: "310.12" }] },
  ],
  keys: [
    { id: "k1", venue: "Hyperliquid (trade.xyz)", account: 0, scope: "Trading on this account only", expiresAtMs: NOW + 12 * DAY, status: "active" },
    { id: "k2", venue: "Arcus", account: 0, scope: "Sub-account 0 only", expiresAtMs: NOW + 3 * DAY, status: "active" },
  ],
  statements: [
    { epoch: 412, period: "2026-11-10", proof: "verified", encrypted: true },
    { epoch: 411, period: "2026-11-09", proof: "verified", encrypted: true },
    { epoch: 410, period: "2026-11-08", proof: "pending", encrypted: true },
  ],
  positions: [
    { market: "SPX", side: "short", notional: "800 USDG", venue: "Hyperliquid (trade.xyz)" },
    { market: "TSLA", side: "short", notional: "450 USDG", venue: "Arcus" },
  ],
  mandate: { template: "Weekend hedge", summary: "Hedge Stock Token exposure with an index perp over the weekend.", perOrderUsd: 500, grossUsd: 5000 },
  nextRun: "2026-11-13 21:00 UTC",
  exitSteps: [
    { id: "s1", group: "vault", label: "Withdraw from the vault on Account 1" },
    { id: "s2", group: "vault", label: "Withdraw from the vault on Account 2" },
    { id: "s3", group: "venue", label: "Withdraw from Hyperliquid (trade.xyz)" },
    { id: "s4", group: "venue", label: "Withdraw from Arcus" },
    { id: "s5", group: "revoke", label: "Revoke the Hyperliquid agent key" },
    { id: "s6", group: "revoke", label: "Revoke the Arcus agent key" },
  ],
};

export const mocks: Record<string, AppState> = {
  connected: base,
  disconnected: { ...base, wallet: { connected: false }, accounts: [], keys: [], positions: [], mandate: null, nextRun: null, exitSteps: [] },
  newUser: { ...base, accounts: [], keys: [], positions: [], mandate: null, nextRun: null, exitSteps: [] },
  regionClosed: { ...base, region: "closed" },
  relayerDown: { ...base, relayer: "down" },
  killOn: { ...base, killSwitch: true },
  expiredKey: { ...base, keys: [{ ...base.keys[0], expiresAtMs: NOW - 2 * DAY, status: "expired" }, base.keys[1]] },
  noKeys: { ...base, keys: [] },
  seated: { ...base, service: "seat" },
  noSeat: { ...base, keys: [], service: "none" },
  serviceFull: { ...base, keys: [], service: "full" },
  serviceBusy: { ...base, keys: [], service: "busy" },
  serviceDown: { ...base, service: "down" },
};

export const defaultState: AppState = base;
