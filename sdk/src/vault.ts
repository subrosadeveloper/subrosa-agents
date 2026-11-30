// AgentVault helpers: counterfactual address (fund before deploy) and the owner's gasless typed data.
import { encodeAbiParameters, keccak256, concat, getContractAddress, type Address, type Hex } from "viem";

export interface Policy { agent: Address; agentUntil: bigint; dayCapUsd6: bigint; maxTradeUsd6: bigint; maxSlippageBps: number }

export const cloneInitCode = (impl: Address): Hex =>
  concat(["0x3d602d80600a3d3981f3363d3d373d3d3d363d73", impl, "0x5af43d82803e903d91602b57fd5bf3"]);

export function vaultAddress(factory: Address, impl: Address, owner: Address, salt: Hex): Address {
  const s = keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [owner, salt]));
  return getContractAddress({ opcode: "CREATE2", from: factory, salt: s, bytecodeHash: keccak256(cloneInitCode(impl)) });
}

export const domain = (factory: Address, chainId: number) => ({ name: "Agent Vaults", version: "1", chainId, verifyingContract: factory });

const PolicyT = [
  { name: "agent", type: "address" }, { name: "agentUntil", type: "uint64" }, { name: "dayCapUsd6", type: "uint64" },
  { name: "maxTradeUsd6", type: "uint64" }, { name: "maxSlippageBps", type: "uint16" }] as const;

export const openTypedData = (factory: Address, chainId: number, owner: Address, salt: Hex, policy: Policy, nonce: bigint, deadline: bigint) => ({
  domain: domain(factory, chainId),
  types: { Open: [{ name: "owner", type: "address" }, { name: "salt", type: "bytes32" }, { name: "policy", type: "Policy" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }], Policy: PolicyT },
  primaryType: "Open" as const,
  message: { owner, salt, policy, nonce, deadline },
});

export const withdrawTypedData = (factory: Address, chainId: number, vault: Address, token: Address, to: Address, amount: bigint, nonce: bigint, deadline: bigint) => ({
  domain: domain(factory, chainId),
  types: { Withdraw: [{ name: "vault", type: "address" }, { name: "token", type: "address" }, { name: "to", type: "address" }, { name: "amount", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }] },
  primaryType: "Withdraw" as const,
  message: { vault, token, to, amount, nonce, deadline },
});

export const revokeTypedData = (factory: Address, chainId: number, vault: Address, nonce: bigint, deadline: bigint) => ({
  domain: domain(factory, chainId),
  types: { Revoke: [{ name: "vault", type: "address" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }] },
  primaryType: "Revoke" as const,
  message: { vault, nonce, deadline },
});

/** D47 store-only binding: the vault's owner names the HyperCore account (and the registrar that may record it);
 *  a relayer submits it, so the owner needs no gas. Matches the factory's
 *  bindHyperCoreAccountBySig(vault, hlAccount, registrar, deadline, sig), BIND_TYPEHASH
 *  BindHyperCore(address vault,address hlAccount,address registrar,uint256 nonce,uint256 deadline), on the owner nonce.
 *  Nothing is called on HyperCore from the vault in W1; the W1.5 adapter reads the stored binding. */
export const bindHyperCoreTypedData = (factory: Address, chainId: number, vault: Address, hlAccount: Address, registrar: Address, nonce: bigint, deadline: bigint) => ({
  domain: domain(factory, chainId),
  types: { BindHyperCore: [{ name: "vault", type: "address" }, { name: "hlAccount", type: "address" }, { name: "registrar", type: "address" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }] },
  primaryType: "BindHyperCore" as const,
  message: { vault, hlAccount, registrar, nonce, deadline },
});

/** B:71/B:80: the owner names where venue margin for `venue` lands (bytes32(0) clears it); a relayer submits it, so the
 *  owner needs no gas. Matches the factory's setVenueAccountBySig(vault, venue, account, deadline, sig),
 *  SET_VENUE_ACCOUNT_TYPEHASH SetVenueAccount(address vault,address venue,bytes32 account,uint256 nonce,uint256 deadline),
 *  on the owner nonce. Venue and account are both signed, so nobody else can redirect margin. */
export const setVenueAccountTypedData = (factory: Address, chainId: number, vault: Address, venue: Address, account: Hex, nonce: bigint, deadline: bigint) => ({
  domain: domain(factory, chainId),
  types: { SetVenueAccount: [{ name: "vault", type: "address" }, { name: "venue", type: "address" }, { name: "account", type: "bytes32" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }] },
  primaryType: "SetVenueAccount" as const,
  message: { vault, venue, account, nonce, deadline },
});

/** Elysium chain ids (live-checked 2026-11-27): mainnet 99901, testnet 99801. Gas is native HYPE. */
export const ELYSIUM_CHAIN_ID = { mainnet: 99901, testnet: 99801 } as const;
