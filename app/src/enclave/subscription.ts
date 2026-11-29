// Plan limits where strategy accounts and mandates are opened (Overview §7, Backend §9). The enclave already holds
// every master's keys, so grouping a user's masters under their subscription tag here links nothing new; the tag is
// never posted next to a master. Exits never come here: closes, revokes and withdrawals read no plan.
import { activePlan, accountAllowed, mandateAllowed, type Payment, type PlanSpec } from "../../../sdk/src/subscription";

/** The user's subscription for a master: its tag and the `Paid` events (with payer) for that tag. Null = none known. */
export type ClaimReader = (master: string) => Promise<{ tag: string; payments: Payment[] } | null>;
export type Opening = { kind: "account" } | { kind: "mandate"; template: string };
export interface PlanGate { gate(master: string, nowMs: number, o: Opening): Promise<string | null> }

export function planGate(plans: readonly PlanSpec[], templates: readonly string[], read: ClaimReader): PlanGate {
  const byTag = new Map<string, Set<string>>();
  return {
    async gate(master, nowMs, o) {
      const m = master.toLowerCase();
      const claim = await read(m).catch(() => null);
      if (!claim) return "no_plan";
      const accts = byTag.get(claim.tag) ?? new Set<string>();
      const plan = activePlan(plans, claim.payments, [...accts, m], nowMs);
      if (!plan) return "no_plan";
      if (o.kind === "mandate") return mandateAllowed(plan, o.template, templates) ? null : "plan_custom_mandate";
      if (!accts.has(m)) {
        if (!accountAllowed(plan, accts.size)) return "plan_account_limit";
        accts.add(m); byTag.set(claim.tag, accts);
      }
      return null;
    },
  };
}
