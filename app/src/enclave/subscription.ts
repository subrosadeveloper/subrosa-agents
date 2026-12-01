// Plan limits where strategy accounts and mandates are opened (Overview §7, Backend §9). The enclave already holds
// every master's keys, so grouping a user's masters under their subscription tag here links nothing new; the tag is
// never posted next to a master. Exits never come here: closes, revokes and withdrawals read no plan.
import { getAddress, parseAbiItem, toEventSelector, type Address, type Hex, type PublicClient } from "viem";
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

/** Overview 149: the weekly performance attestation is a Plus feature. True when the master's plan in force at
 *  `nowMs` is Plus; no claim, no plan or a read failure is false (fail closed: the holder is left out that week). */
export function weeklyGate(plans: readonly PlanSpec[], read: ClaimReader): (master: string, nowMs: number) => Promise<boolean> {
  return async (master, nowMs) => {
    const m = master.toLowerCase();
    const claim = await read(m).catch(() => null);
    if (!claim) return false;
    return activePlan(plans, claim.payments, [m], nowMs)?.name === "Plus";
  };
}

// ---- the Paid-event half of the ClaimReader (Backend §9: SubscriptionRouter on Elysium) ----
// Paid(bytes32 indexed accountTag, uint8 planId, uint8 periods, uint64 paidUntil, uint256 amount). The payer is not in
// the event: pay() moves USDC with transferFrom(msg.sender, ...), so the payer is the `from` of the USDC Transfer logs
// the same call wrote just before Paid. Any RPC failure or a Paid without its Transfer throws; planGate turns a throw
// into "no_plan", so openings fail closed and nothing else (exits never read a plan) is touched.

const PAID = parseAbiItem("event Paid(bytes32 indexed accountTag, uint8 planId, uint8 periods, uint64 paidUntil, uint256 amount)");
const TRANSFER_TOPIC = toEventSelector("Transfer(address,address,uint256)");

/** Every `Paid` for `tag` on the router, each with the wallet that paid it. */
export function routerPayments(pub: Pick<PublicClient, "getLogs" | "getTransactionReceipt">, router: Address, usdc: Address, fromBlock = 0n) {
  const r = getAddress(router), u = getAddress(usdc);
  return async (tag: Hex): Promise<Payment[]> => {
    const logs = await pub.getLogs({ address: r, event: PAID, args: { accountTag: tag }, fromBlock, toBlock: "latest" });
    const out: Payment[] = [];
    for (const l of logs) {
      if (l.removed || l.transactionHash === null || l.logIndex === null) throw new Error("pending Paid log");
      const rc = await pub.getTransactionReceipt({ hash: l.transactionHash });
      const t = rc.logs.filter((x) => getAddress(x.address) === u && x.topics[0] === TRANSFER_TOPIC && x.logIndex !== null && x.logIndex < l.logIndex!).pop();
      if (!t || !t.topics[1]) throw new Error("Paid without its USDC transfer");
      const payer = getAddress(`0x${t.topics[1].slice(26)}`);
      out.push({ planId: Number(l.args.planId), paidUntil: Number(l.args.paidUntil), payer });
    }
    return out;
  };
}
