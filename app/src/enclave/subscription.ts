// Plan limits where strategy accounts and mandates are opened (Overview §7, Backend §9). The enclave already holds
// every master's keys, so grouping a user's masters under their subscription tag here links nothing new; the tag is
// never posted next to a master. Exits never come here: closes, revokes and withdrawals read no plan.
import { createHash } from "node:crypto";
import { getAddress, parseAbiItem, toEventSelector, type Address, type Hex, type PublicClient } from "viem";
import { activePlan, accountAllowed, mandateAllowed, type Payment, type PlanSpec } from "../../../sdk/src/subscription";

/** The user's subscription for a master: its tag and the `Paid` events (with payer) for that tag. Null = none known.
 *  `tag`: the tag the request named (a newcomer's, before any seat exists); unset = the master's sealed tag. */
export type ClaimReader = (master: string, tag?: string) => Promise<{ tag: string; payments: Payment[] } | null>;
export type Opening = { kind: "account" } | { kind: "mandate"; template: string };
export interface PlanGate {
  gate(master: string, nowMs: number, o: Opening, tag?: string): Promise<string | null>;
  /** The account the gate let in now has a seat: seal its tag's account set (audit DRV-L2). Throws when sealing fails. */
  commit?(master: string): Promise<void>;
  /** The opening failed before a seat existed: the account the gate let in no longer counts. */
  release?(master: string): void;
}
/** Where the per-tag account sets are kept (the enclave sealer). Absent = memory only (tests). */
export type SetStore = { seal(n: string, b: Uint8Array): Promise<void>; unseal(n: string): Promise<Uint8Array>; has(n: string): Promise<boolean> };
export const SUB_ACCOUNTS_PREFIX = "subacct/";

/** Audit DRV-L2: the accounts opened under each subscription tag are sealed under `subacct/<sha256(tag)>`, so a restart
 *  cannot let a plan open more accounts than it allows. A set is loaded once per tag; a failed load refuses (no_plan). */
export function planGate(plans: readonly PlanSpec[], templates: readonly string[], read: ClaimReader, store?: SetStore): PlanGate {
  const byTag = new Map<string, Set<string>>();
  const loading = new Map<string, Promise<Set<string>>>();
  /** master -> tag for an account the gate let in that has no seat yet (commit seals it, release drops it). */
  const pending = new Map<string, string>();
  const name = (tag: string) => `${SUB_ACCOUNTS_PREFIX}${createHash("sha256").update(tag).digest("hex")}`;
  const load = (tag: string): Promise<Set<string>> => {
    const have = byTag.get(tag);
    if (have) return Promise.resolve(have);
    let p = loading.get(tag);
    if (!p) {
      p = (async () => {
        const set = new Set<string>();
        if (store && (await store.has(name(tag)))) {
          const v: unknown = JSON.parse(new TextDecoder().decode(await store.unseal(name(tag))));
          if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new Error("bad account set");
          for (const x of v) set.add(x);
        }
        byTag.set(tag, set);
        return set;
      })().finally(() => loading.delete(tag));
      loading.set(tag, p);
    }
    return p;
  };
  return {
    async gate(master, nowMs, o, tag) {
      const m = master.toLowerCase();
      const claim = await read(m, tag).catch(() => null);
      if (!claim) return "no_plan";
      const accts = await load(claim.tag).catch(() => null);
      if (!accts) return "no_plan";
      const plan = activePlan(plans, claim.payments, [...accts, m], nowMs);
      if (!plan) return "no_plan";
      if (o.kind === "mandate") return mandateAllowed(plan, o.template, templates) ? null : "plan_custom_mandate";
      if (!accts.has(m)) {
        if (!accountAllowed(plan, accts.size)) return "plan_account_limit";
        accts.add(m); pending.set(m, claim.tag);
      }
      return null;
    },
    async commit(master) {
      const m = master.toLowerCase(), tag = pending.get(m);
      if (tag === undefined) return;
      pending.delete(m);
      if (!store) return;
      const accts = byTag.get(tag);
      // only accounts with a seat: another opening on the same tag still waiting on its venue is not written
      if (accts) await store.seal(name(tag), new TextEncoder().encode(JSON.stringify([...accts].filter((x) => pending.get(x) !== tag))));
    },
    release(master) {
      const m = master.toLowerCase(), tag = pending.get(m);
      if (tag === undefined) return;
      pending.delete(m);
      byTag.get(tag)?.delete(m);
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
// The tag is keccak256(subSecret) with subSecret = keccak256("subscription-secret/v1" || root) made on the user's
// device (GATE2-M1). The tag is public (Paid event), so no request may name it: requests carry subSecret, and the
// schema (schema.ts) computes the tag and drops the secret before any handler runs. Every tag reaching this module
// (a newcomer's through the HMAC-bound ticket, an owner's for its seal) was computed that way, so naming a paid tag
// proves nothing. The tag (never the secret) is kept sealed under `sub/<master>`: never posted, never logged. No tag = no claim (null), so the plan gate answers no_plan and the weekly check is false (fail closed).

const TAG_RE = /^0x[0-9a-f]{64}$/;
const ZERO_TAG = `0x${"0".repeat(64)}`;
export const SUB_TAG_PREFIX = "sub/";

/** `mirror` (D81, the trading enclave's book only): re-writes the reporter's plain copy of a tag already sealed. */
export interface TagBook { get(master: string): Promise<Hex | null>; put(master: string, tag: Hex): Promise<void>; mirror?(master: string, tag: Hex): Promise<void> }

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
  return async (master, named) => {
    // a named tag (a newcomer's: computed by the enclave from its subSecret, carried in the HMAC-bound ticket) is
    // used for this read only and never sealed here
    const n = named?.toLowerCase();
    const tag = n !== undefined ? (TAG_RE.test(n) && n !== ZERO_TAG ? (n as Hex) : null) : await tags.get(master);
    if (!tag) return null;
    return { tag, payments: await payments(tag) };
  };
}
