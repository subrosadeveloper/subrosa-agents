// Overview §7 and Backend §9: a flat plan, Solo 19 or Plus 49 USDC a month, paid in USDC on Elysium to the
// SubscriptionRouter (it splits 80/10/5/5 in the same call) from a different account than any strategy master. The
// payer is the connected wallet; a wallet that is one of the user's own derived masters is refused before anything is
// signed. Plans gate only opening new accounts and mandates: nothing here touches a vault, a key or the exit.
import { encodeFunctionData, parseAbi, parseAbiItem, type Address, type Hex } from "viem";
import json from "../generated/contracts.json";
import { brand } from "../sdk";
import type { PlanSpec } from "../../../sdk/src/subscription";
import { ChainMismatch, deployBlock } from "./contracts";
import { publicClient } from "./factory";
import { currentMasters, subscriptionTag } from "./session";
import { getWallet } from "./wallet";

export const ROUTER_ABI = parseAbi([
  "function pay(bytes32 accountTag, uint8 planId, uint8 periods, uint256 maxAmount)",
  "function paidUntil(bytes32 accountTag) view returns (uint64)",
]);
const ERC20_APPROVE = parseAbi(["function approve(address spender, uint256 amount) returns (bool)"]);

export const PAYER_IS_MASTER = "Pay from a different account than any strategy account. Switch your wallet to another account and try again.";

export const plans = (): readonly PlanSpec[] => brand.plans;

/** The router and USDC on a chain, only from the generated contracts.json (R8). */
export function routerFor(chainId: number): { router: Address; usdc: Address } {
  const e = (json as unknown as Record<string, { addresses: Record<string, string> }>)[String(chainId)];
  const router = e?.addresses.SubscriptionRouter;
  const usdc = e?.addresses.USDC ?? e?.addresses.MockUSDC;
  if (!router || !usdc) throw new ChainMismatch(chainId);
  return { router: router as Address, usdc: usdc as Address };
}

/** The two transactions the wallet sends: a USDC allowance of exactly the price, then pay with that price as the cap. */
export function payCalls(chainId: number, planId: number, periods: number, tag: Hex): { to: Address; data: Hex }[] {
  const p = plans().find((x) => x.id === planId);
  if (!p) throw new Error("that plan is not offered");
  if (!Number.isInteger(periods) || periods < 1 || periods > 12) throw new Error("pay for 1 to 12 months");
  const amount = BigInt(p.priceUsd6) * BigInt(periods);
  const { router, usdc } = routerFor(chainId);
  return [
    { to: usdc, data: encodeFunctionData({ abi: ERC20_APPROVE, functionName: "approve", args: [router, amount] }) },
    { to: router, data: encodeFunctionData({ abi: ROUTER_ABI, functionName: "pay", args: [tag, planId, periods, amount] }) },
  ];
}

/** Pay for `periods` months of a plan from the connected wallet. */
export async function payPlan(planId: number, periods = 1, o: { waitMined?: (h: Hex) => Promise<void> } = {}): Promise<void> {
  const waitMined = o.waitMined ?? (async (hash: Hex) => {
    const r = await publicClient().waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error("the USDC allowance did not go through; nothing was paid");
  });
  const w = getWallet();
  if (!w) throw new Error("connect a wallet before this");
  const tag = subscriptionTag(); // throws while locked
  const own = new Set(currentMasters().map((m) => m.address.toLowerCase()));
  if (own.has(w.address.toLowerCase())) throw new Error(PAYER_IS_MASTER);
  const calls = payCalls(await w.chainId(), planId, periods, tag);
  await waitMined(await w.sendTransaction(calls[0])); // the allowance first, so the wallet can price the payment
  await w.sendTransaction(calls[1]);
}

/** Unix seconds the subscription is paid until (0 = never paid). */
export async function paidUntil(chainId: number): Promise<number> {
  const { router } = routerFor(chainId);
  return Number(await publicClient().readContract({ address: router, abi: ROUTER_ABI, functionName: "paidUntil", args: [subscriptionTag()] }));
}

const PAID = parseAbiItem("event Paid(bytes32 indexed accountTag, uint8 planId, uint8 periods, uint64 paidUntil, uint256 amount)");

/** How many strategy accounts the plan in force allows (Overview §7: Solo 1, Plus up to 3), from the router's Paid
 *  events for this user's subscription tag; 0 when no plan is paid up. The enclave applies the same limit to new
 *  accounts; nothing here hides an account that already has a vault, and the exit never reads it. The scan goes in
 *  chunks from the router's deploy block and resumes where it stopped (Elysium makes several blocks a second). */
const paidSeen = new Map<string, { next: bigint; paid: { planId: number; paidUntil: number }[] }>();
export const _resetPlanScanForTests = () => paidSeen.clear();
export async function planAccounts(chainId: number, nowMs: number = Date.now()): Promise<number> {
  const { router } = routerFor(chainId);
  const tag = subscriptionTag(), key = `${chainId}:${tag}`;
  const st = paidSeen.get(key) ?? { next: deployBlock(chainId, "SubscriptionRouter"), paid: [] };
  const latest = await publicClient().getBlockNumber();
  let chunk = 50_000n;
  while (st.next <= latest) {
    const to = st.next + chunk - 1n < latest ? st.next + chunk - 1n : latest;
    let logs;
    try {
      logs = await publicClient().getLogs({ address: router, event: PAID, args: { accountTag: tag }, fromBlock: st.next, toBlock: to });
    } catch (e) {
      if (chunk > 1_000n) { chunk /= 2n; continue; }
      paidSeen.set(key, st);
      throw e;
    }
    for (const l of logs) st.paid.push({ planId: Number(l.args.planId), paidUntil: Number(l.args.paidUntil) });
    st.next = to + 1n;
  }
  paidSeen.set(key, st);
  let best = 0;
  for (const x of st.paid) {
    const p = plans().find((q) => q.id === x.planId);
    if (p && x.paidUntil * 1000 > nowMs) best = Math.max(best, p.maxAccounts);
  }
  return best;
}
