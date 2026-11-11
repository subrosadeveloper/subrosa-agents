// Hyperliquid (HIP-3, e.g. trade.xyz equity/index/commodity perps). The user's own master wallet signs
// approveAgent once; the agent key lives in the enclave and can trade but not withdraw or send to others.
// Limits from the docs (fetched 2026-11-09): 1 unnamed + 3 named agents per account, +2 per sub-account,
// expiry at most 180 days, never reuse an agent address. Sub-accounts are publicly linked to their master,
// so privacy needs one fresh master per strategy, never sub-accounts.
import type { Address, Hex } from "viem";

export const HL_MAX_AGENT_DAYS = 180;

export interface ApproveAgentArgs {
  agentAddress: Address;
  agentName?: string; //       named agents survive alongside the unnamed one
  validUntilMs?: number; //    expiry; must be <= now + 180 days
  nonce: number; //            ms timestamp, as Hyperliquid nonces are
  mainnet?: boolean;
  signatureChainId?: Hex; //   the chain id the wallet signs under; SDKs commonly use 0x66eee
}

/** Builds the approveAgent action plus the EIP-712 payload the master wallet signs.
 *  (U) Expiry is encoded as a " valid_until <ms>" suffix on agentName; confirm against the live API before mainnet. */
export function approveAgent(a: ApproveAgentArgs, nowMs = Date.now()) {
  if (a.validUntilMs !== undefined && a.validUntilMs > nowMs + HL_MAX_AGENT_DAYS * 86_400_000) throw new Error("valid_until beyond 180 days");
  if (a.validUntilMs !== undefined && a.validUntilMs <= nowMs) throw new Error("valid_until in the past");
  const sigChain = a.signatureChainId ?? "0x66eee";
  const base = a.agentName ?? "";
  const agentName = a.validUntilMs !== undefined ? `${base} valid_until ${a.validUntilMs}`.trim() : base;
  const hyperliquidChain = a.mainnet === false ? "Testnet" : "Mainnet";
  const action = { type: "approveAgent", signatureChainId: sigChain, hyperliquidChain, agentAddress: a.agentAddress, agentName, nonce: a.nonce };
  const typedData = {
    domain: { name: "HyperliquidSignTransaction", version: "1", chainId: Number(sigChain), verifyingContract: "0x0000000000000000000000000000000000000000" as Address },
    types: { "HyperliquidTransaction:ApproveAgent": [
      { name: "hyperliquidChain", type: "string" }, { name: "agentAddress", type: "address" },
      { name: "agentName", type: "string" }, { name: "nonce", type: "uint64" }] },
    primaryType: "HyperliquidTransaction:ApproveAgent" as const,
    message: { hyperliquidChain, agentAddress: a.agentAddress, agentName, nonce: BigInt(a.nonce) },
  };
  // unnamed agent: the field is signed as "" but omitted from the posted action
  const postAction = a.agentName === undefined && a.validUntilMs === undefined ? (({ agentName: _, ...rest }) => rest)(action) : action;
  return { action: postAction, typedData };
}

/** Never reuse an agent address on Hyperliquid (nonce-pruning replay risk). */
export function assertFreshAgent(addr: Address, everUsed: Set<string>) {
  if (everUsed.has(addr.toLowerCase())) throw new Error("agent address was used before");
}

/** Actions an approved agent may sign, per docs. Anything that moves funds to another address is excluded. */
export const HL_AGENT_ACTIONS = ["order", "cancel", "cancelByCloid", "modify", "batchModify", "scheduleCancel", "updateLeverage", "updateIsolatedMargin", "twapOrder", "twapCancel"] as const;
export const HL_USER_ONLY_ACTIONS = ["withdraw3", "usdSend", "spotSend", "sendAsset", "approveAgent", "approveBuilderFee"] as const;
