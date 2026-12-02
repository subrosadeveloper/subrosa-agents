// Plans (Overview §7, Backend §9): Solo 19 USDC a month (1 agent, 1 strategy account, the templates), Plus 49 USDC a
// month (up to 3 strategy accounts, custom mandates). Paid in USDC on Elysium through the SubscriptionRouter (split
// 80/10/5/5 on chain), from an account other than any strategy master. Plans gate only new accounts and new mandates:
// closes, revokes and withdrawals never read a plan.
import { keccak256, type Hex } from "viem";

/** The subscription tag the router is paid with: a commitment to the device-only secret (sdk derive.ts
 *  subscriptionSecret). The enclave computes it from the secret a request carries and never takes a bare tag. */
export const subscriptionTagOf = (secret: Hex): Hex => keccak256(secret);

export interface PlanSpec {
  id: number; //            SubscriptionRouter plan id
  name: "Solo" | "Plus";
  priceUsd6: number; //     USDC units (6 decimals) per period
  periodSecs: number;
  maxAccounts: number; //   strategy accounts (masters) the plan may open
  customMandates: boolean; // false = the built-in templates only
}

/** One `Paid` event for the user's subscription tag, with the wallet that sent the payment. */
export interface Payment { planId: number; paidUntil: number; payer: string }

/** The plan in force now, or null. A payment sent from any strategy master does not count (Backend §9: pay from a
 *  different account, so the subscription never links the trading accounts on chain). */
export function activePlan(plans: readonly PlanSpec[], payments: readonly Payment[], masters: readonly string[], nowMs: number): PlanSpec | null {
  const own = new Set(masters.map((m) => m.toLowerCase()));
  let best: { p: PlanSpec; until: number } | null = null;
  for (const x of payments) {
    if (own.has(x.payer.toLowerCase()) || !(x.paidUntil * 1000 > nowMs)) continue;
    const p = plans.find((q) => q.id === x.planId);
    if (p && (!best || p.maxAccounts > best.p.maxAccounts || (p.maxAccounts === best.p.maxAccounts && x.paidUntil > best.until))) best = { p, until: x.paidUntil };
  }
  return best?.p ?? null;
}

/** Account index i (0-based) may be opened under the plan. */
export const accountAllowed = (p: PlanSpec, accountIndex: number | undefined): boolean => (accountIndex ?? 0) >= 0 && (accountIndex ?? 0) < p.maxAccounts;
/** A mandate on a built-in template is fine on every plan; anything else is a custom mandate (Plus). */
export const mandateAllowed = (p: PlanSpec, template: string, templates: readonly string[]): boolean => templates.includes(template) || p.customMandates;
