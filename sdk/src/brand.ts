import type { PolicyConfig, VenueId } from "./policy";
import type { SliceConfig } from "./exec";

export interface BrandConfig {
  name: string;
  ticker: string;
  audience: "retail" | "desk";
  promise: string;
  venues: { id: VenueId; phase: 1 | 2 | 3; role: string }[];
  accounts: { mastersPerUser: [number, number]; subAccountsForSeparation: false };
  policy: PolicyConfig;
  exec: Omit<SliceConfig, "seed" | "accounts">;
  receipts: { epochHours: number; publicPerformanceDelayDays: number; aggregateOnly: boolean };
  fees: { model: "subscription" | "per-account-retainer"; builderCode: false; settle: "USDG on Robinhood Chain" };
  agentKeyDays: { hyperliquid: number; arcus: number };
  templates: { id: string; title: string; mandate: string }[];
}
