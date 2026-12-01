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

// ---- the master -> subscription tag half (D79: Plus is read from the on-chain plan payment) ----
// The tag is keccak("subscription/v1" || root), made on the user's device; the enclave cannot derive it. The owner
// names it in a signed request once a seat exists, and it is kept sealed under `sub/<master>`: never posted, never
// logged. No tag = no claim (null), so the plan gate answers no_plan and the weekly check is false (fail closed).

const TAG_RE = /^0x[0-9a-f]{64}$/;
const ZERO_TAG = `0x${"0".repeat(64)}`;
export const SUB_TAG_PREFIX = "sub/";

export interface TagBook { get(master: string): Promise<Hex | null>; put(master: string, tag: Hex): Promise<void> }

/** Sealed master -> tag records. A bad stored value reads as no tag. */
export function sealedTagBook(s: { seal(n: string, b: Uint8Array): Promise<void>; unseal(n: string): Promise<Uint8Array>; has(n: string): Promise<boolean> }): TagBook {
  const name = (m: string) => `${SUB_TAG_PREFIX}${getAddress(m).toLowerCase()}`;
  return {
    async get(m) {
      if (!(await s.has(name(m)))) return null;
      const t = new TextDecoder().decode(await s.unseal(name(m)));
      return TAG_RE.test(t) && t !== ZERO_TAG ? (t as Hex) : null;
    },
    async put(m, tag) {
      const t = tag.toLowerCase();
      if (!TAG_RE.test(t) || t === ZERO_TAG) throw new Error("bad subscription tag");
      await s.seal(name(m), new TextEncoder().encode(t));
    },
  };
}

/** The ClaimReader over the chain: the master's sealed tag, then every Paid for it on the SubscriptionRouter (with
 *  its payer). No tag = null. A failed chain read throws, and both gates turn a throw into a refusal. */
export function chainClaimReader(tags: Pick<TagBook, "get">, payments: (tag: Hex) => Promise<Payment[]>): ClaimReader {
  return async (master) => {
    const tag = await tags.get(master);
    if (!tag) return null;
    return { tag, payments: await payments(tag) };
  };
}
