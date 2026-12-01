// Elysium spot through the user's own AgentVault (Overview 95, 133; Backend B:30, B:122, B:183): "children call
// AgentVault.swap against a listed adapter (e.g. a HyperSwap or Elysium-native AMM router) directly". This module
// builds that call for one exec child. It trusts nothing it is given: the adapter must be listed in the registry
// (listing is timelocked on chain) and both tokens must be listed assets with a price source; the vault itself values
// the input with the registry oracle (the HyperCore-price source where one is listed), enforces dayCap and maxTrade
// and sets the minimum output from the oracle and the owner's slippage. The agent key can call swap and nothing that
// moves funds out: withdraw stays owner-only and ungated.
// The live trading path still waits on a listed Elysium token with an on-chain price (registry queue + apply by the
// Safe): until one is listed every child is refused here with `not_listed`, and the vault would refuse it too.
import { encodeFunctionData, getAddress, type Address, type Hex } from "viem";
import type { Policy } from "../../../sdk/src/vault";

/** The spec's default policy slippage for Elysium spot: 1% (B:122). The vault caps any owner choice at 20%. */
export const DEFAULT_SPOT_SLIPPAGE_BPS = 100;
export const MAX_SLIPPAGE_BPS = 2000;

/** The vault policy for Elysium spot: dayCap and maxTrade from the plan's limits, 1% slippage unless the owner set a
 *  tighter or looser one within the vault's 20% bound. */
export function spotPolicy(o: { agent: Address; agentUntil: bigint; dayCapUsd6: bigint; maxTradeUsd6: bigint; slippageBps?: number }): Policy {
  const s = o.slippageBps ?? DEFAULT_SPOT_SLIPPAGE_BPS;
  if (!Number.isInteger(s) || s < 0 || s > MAX_SLIPPAGE_BPS) throw new Error("slippage out of range");
  if (o.maxTradeUsd6 <= 0n || o.maxTradeUsd6 > o.dayCapUsd6) throw new Error("maxTrade must be above 0 and at most dayCap");
  return { agent: getAddress(o.agent), agentUntil: o.agentUntil, dayCapUsd6: o.dayCapUsd6, maxTradeUsd6: o.maxTradeUsd6, maxSlippageBps: s };
}

/** What the registry says, read on chain (isAdapter(a), asset(t).listed). */
export interface SpotRegistry { isAdapter(a: Address): Promise<boolean>; isListedAsset(t: Address): Promise<boolean> }

export interface SpotChild { vault: Address; adapter: Address; tokenIn: Address; tokenOut: Address; amountIn: bigint; data: Hex }
export type SpotCall = { ok: true; to: Address; data: Hex } | { ok: false; code: "not_listed" | "bad_child" };

const SWAP_ABI = [{ type: "function", name: "swap", stateMutability: "nonpayable", outputs: [{ name: "got", type: "uint256" }],
  inputs: [{ name: "adapter", type: "address" }, { name: "tokenIn", type: "address" }, { name: "tokenOut", type: "address" }, { name: "amountIn", type: "uint256" }, { name: "data", type: "bytes" }] }] as const;

/** One exec child -> the AgentVault.swap call the agent key sends, or a refusal. */
export async function spotSwapCall(c: SpotChild, reg: SpotRegistry): Promise<SpotCall> {
  if (c.amountIn <= 0n || c.tokenIn.toLowerCase() === c.tokenOut.toLowerCase() || !/^0x([0-9a-fA-F]{2})*$/.test(c.data)) return { ok: false, code: "bad_child" };
  const [a, i, o] = await Promise.all([reg.isAdapter(c.adapter), reg.isListedAsset(c.tokenIn), reg.isListedAsset(c.tokenOut)]).catch(() => [false, false, false]);
  if (!a || !i || !o) return { ok: false, code: "not_listed" };
  return { ok: true, to: getAddress(c.vault), data: encodeFunctionData({ abi: SWAP_ABI, functionName: "swap", args: [getAddress(c.adapter), getAddress(c.tokenIn), getAddress(c.tokenOut), c.amountIn, c.data] }) };
}
