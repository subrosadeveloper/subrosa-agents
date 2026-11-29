import type { PolicyConfig, VenueId } from "./policy";
import type { SliceConfig } from "./exec";
import type { PlanSpec } from "./subscription";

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
  fees: { model: "subscription" | "per-account-retainer"; builderCode: false; settle: "USDC on Elysium" };
  agentKeyDays: { hyperliquid: number };
  templates: { id: string; title: string; mandate: string }[];
  plans: PlanSpec[];
}
