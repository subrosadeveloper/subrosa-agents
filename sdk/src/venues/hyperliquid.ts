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

/** The name part of an agent name (before " valid_until <ms>") is at most 16 chars. */
export const HL_AGENT_NAME_MAX = 16;

/** Builds the approveAgent action plus the EIP-712 payload the master wallet signs.
 *  Expiry is encoded as a " valid_until <unix ms>" suffix on agentName (official SDKs; at most 180 days ahead). */
export function approveAgent(a: ApproveAgentArgs, nowMs = Date.now()) {
  if (a.validUntilMs !== undefined && a.validUntilMs > nowMs + HL_MAX_AGENT_DAYS * 86_400_000) throw new Error("valid_until beyond 180 days");
  if (a.validUntilMs !== undefined && a.validUntilMs <= nowMs) throw new Error("valid_until in the past");
  // the venue reads "<name> valid_until <unix ms>": an integer in MILLISECONDS (a seconds value is about 1.8e9, which
  // would already be in the past) and a name part of at most 16 chars
  if (a.validUntilMs !== undefined && (!Number.isSafeInteger(a.validUntilMs) || a.validUntilMs < 1e12)) throw new Error("valid_until must be integer unix milliseconds");
  if ((a.agentName ?? "").length > HL_AGENT_NAME_MAX) throw new Error(`agent name over ${HL_AGENT_NAME_MAX} chars`);
  if (/valid_until/.test(a.agentName ?? "")) throw new Error("agent name must not carry its own valid_until");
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

/** Actions our agent signer signs: exactly what the adapter sends (place = updateLeverage + order; cancel by oid or
 *  client id). Everything else is refused before signing (D30/D51), whatever the venue would accept from an agent. */
export const HL_AGENT_ACTIONS = ["order", "cancel", "cancelByCloid", "updateLeverage"] as const;
/** Action types (exact names from the official Python and TypeScript SDKs, 2026-11-27) our signer must refuse: every
 *  transfer, withdrawal and approval, agentSendAsset (an agent moving funds between the user's dexes, D59), staking and
 *  delegation, vault, sub-account, multisig, deploy and account-setting actions. Pinned by a test; the signer itself
 *  is an allow-list, so a type missing here is refused all the same. */
export const HL_REFUSED_ACTIONS = [
  // transfers and withdrawals
  "withdraw3", "usdSend", "spotSend", "sendAsset", "agentSendAsset", "usdClassTransfer", "sendToEvmWithData", "subAccountTransfer",
  "subAccountSpotTransfer", "vaultTransfer", "vaultDistribute", "hip3LiquidatorTransfer", "topUpIsolatedOnlyMargin", "borrowLend",
  // staking and delegation
  "cDeposit", "cWithdraw", "tokenDelegate", "claimRewards", "linkStakingUser", "stakingLinkDisableTradingUser", "CValidatorAction", "CSignerAction",
  "cValidatorAction", "cSignerAction", "validatorL1Stream",
  // approvals, accounts, multisig, deploys, settings
  "approveAgent", "approveBuilderFee", "convertToMultiSigUser", "multiSig", "createSubAccount", "subAccountModify", "createVault", "vaultModify",
  "spotDeploy", "perpDeploy", "evmUserModify", "userDexAbstraction", "agentEnableDexAbstraction", "userSetAbstraction", "agentSetAbstraction",
  "userPortfolioMargin", "setReferrer", "registerReferrer", "setDisplayName", "spotUser", "gossipPriorityBid", "reserveRequestWeight",
  // order actions the adapter never sends (refused so the allow-list stays exactly what is used)
  "modify", "batchModify", "scheduleCancel", "updateIsolatedMargin", "twapOrder", "twapCancel", "noop",
] as const;
export const HL_USER_ONLY_ACTIONS = ["withdraw3", "usdSend", "spotSend", "sendAsset", "approveAgent", "approveBuilderFee"] as const;

export const HL_SIGNATURE_CHAIN_ID = "0x66eee" as const;

/** The user's exit on Hyperliquid: `withdraw3` to an L1 address, signed by the MASTER wallet only (an agent key is
 *  rejected by the server). Returns the action to POST plus the EIP-712 payload; matches hyperliquid-python-sdk
 *  `sign_withdraw_from_bridge_action` byte for byte. Never gated: no pause, delay or allow-list here. */
export function withdraw3TypedData(a: { destination: Address; amountUsd: string; time: number; mainnet: boolean }) {
  if (!/^\d+(\.\d+)?$/.test(a.amountUsd)) throw new Error("amountUsd must be a plain decimal string");
  if (!/^0x[0-9a-fA-F]{40}$/.test(a.destination)) throw new Error("destination must be an address");
  if (!Number.isSafeInteger(a.time) || a.time <= 0) throw new Error("time must be a ms timestamp");
  const hyperliquidChain = a.mainnet ? "Mainnet" : "Testnet";
  const action = { type: "withdraw3", signatureChainId: HL_SIGNATURE_CHAIN_ID, hyperliquidChain, destination: a.destination, amount: a.amountUsd, time: a.time };
  const typedData = {
    domain: { name: "HyperliquidSignTransaction", version: "1", chainId: Number(HL_SIGNATURE_CHAIN_ID), verifyingContract: "0x0000000000000000000000000000000000000000" as Address },
    types: { "HyperliquidTransaction:Withdraw": [
      { name: "hyperliquidChain", type: "string" }, { name: "destination", type: "string" },
      { name: "amount", type: "string" }, { name: "time", type: "uint64" }] },
    primaryType: "HyperliquidTransaction:Withdraw" as const,
    message: { hyperliquidChain, destination: a.destination, amount: a.amountUsd, time: BigInt(a.time) },
  };
  return { action, typedData };
}

/** USDC on HyperCore (spotMeta token 0, read live 2026-11-29): its tokenId per network, and its HyperEVM link
 *  (evmContract mainnet 0x6b9e773128f453f5c2c60935ee2de2cbc5390a24, testnet 0x0b80659a4076e9e93c7dbe0f10675a16a3e5c206). */
export const HL_USDC_TOKEN = { mainnet: "USDC:0x6d1e7cde53ba9467b783cb7c530ce054", testnet: "USDC:0xeb62eee3685fc4c43992febcd9e75443" } as const;
/** HyperCore system address of token index 0 (USDC): first byte 0x20, then the index big-endian (Hyperliquid docs,
 *  "HyperCore <> HyperEVM transfers"). A sendAsset to it is credited on HyperEVM to the SENDER of the action. */
export const HL_USDC_SYSTEM_ADDRESS = "0x2000000000000000000000000000000000000000" as const;

/** Row 79 (Backend B:220): "HyperCore withdrawal back to the master's HyperEVM address". A `sendAsset` of USDC from one
 *  of the master's dexes ("" = main, "xyz" = trade.xyz, ...) to the USDC system address, destinationDex "spot": HyperCore
 *  credits the same USDC to the master's own address on HyperEVM. Signed by the MASTER only (sendAsset is user-only on
 *  Hyperliquid and in HL_REFUSED_ACTIONS for our agent signer). Pure: no fetch, no Subrosa service, never gated (no
 *  pause, delay or allow-list here). Typed data follows hyperliquid-python-sdk SEND_ASSET_SIGN_TYPES. */
export function hyperCoreToEvmTypedData(a: { sourceDex: string; amountUsd: string; nonce: number; mainnet: boolean }) {
  if (!/^\d+(\.\d+)?$/.test(a.amountUsd) || Number(a.amountUsd) <= 0) throw new Error("amountUsd must be a positive plain decimal string");
  if (typeof a.sourceDex !== "string" || a.sourceDex === "spot" || !/^[A-Za-z0-9<>_-]{0,16}$/.test(a.sourceDex)) throw new Error("sourceDex must be a perp dex name (\"\" = main)");
  if (!Number.isSafeInteger(a.nonce) || a.nonce <= 0) throw new Error("nonce must be a ms timestamp");
  const hyperliquidChain = a.mainnet ? "Mainnet" : "Testnet";
  const token = a.mainnet ? HL_USDC_TOKEN.mainnet : HL_USDC_TOKEN.testnet;
  const message = { hyperliquidChain, destination: HL_USDC_SYSTEM_ADDRESS, sourceDex: a.sourceDex, destinationDex: "spot", token, amount: a.amountUsd, fromSubAccount: "", nonce: a.nonce };
  const action = { type: "sendAsset", signatureChainId: HL_SIGNATURE_CHAIN_ID, ...message };
  const typedData = {
    domain: { name: "HyperliquidSignTransaction", version: "1", chainId: Number(HL_SIGNATURE_CHAIN_ID), verifyingContract: "0x0000000000000000000000000000000000000000" as Address },
    types: { "HyperliquidTransaction:SendAsset": [
      { name: "hyperliquidChain", type: "string" }, { name: "destination", type: "string" },
      { name: "sourceDex", type: "string" }, { name: "destinationDex", type: "string" },
      { name: "token", type: "string" }, { name: "amount", type: "string" },
      { name: "fromSubAccount", type: "string" }, { name: "nonce", type: "uint64" }] },
    primaryType: "HyperliquidTransaction:SendAsset" as const,
    message: { ...message, nonce: BigInt(a.nonce) },
  };
  return { action, typedData };
}
