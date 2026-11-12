// Factory calls the web app needs: nonce reads, vault discovery, calldata for self-submit. Addresses via contracts.ts only (R8).
import { createPublicClient, encodeFunctionData, http, parseAbi, parseAbiItem, type Address, type Hex, type PublicClient } from "viem";
import { rpcUrl } from "./env";
import { contractsFor } from "./contracts";

export const FACTORY_ABI = parseAbi([
  "function openBySig(address owner, bytes32 salt, (address agent, uint64 agentUntil, uint64 dayCapUsd6, uint64 maxTradeUsd6, uint16 maxSlippageBps) p, uint256 deadline, bytes sig) returns (address)",
  "function withdrawBySig(address vault, address token, address to, uint256 amount, uint256 deadline, bytes sig)",
  "function revokeBySig(address vault, uint256 deadline, bytes sig)",
  "function nonces(address) view returns (uint256)",
]);
const ERC20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function decimals() view returns (uint8)", "function symbol() view returns (string)"]);

let client: PublicClient | null = null;
export const publicClient = (): PublicClient => (client ??= createPublicClient({ transport: http(rpcUrl()) }));
export const _setClientForTests = (c: PublicClient | null) => { client = c; };

export async function ownerNonce(chainId: number, owner: Address): Promise<bigint> {
  const { factory } = contractsFor(chainId);
  return (await publicClient().readContract({ address: factory, abi: FACTORY_ABI, functionName: "nonces", args: [owner] })) as bigint;
}

export async function vaultsOf(chainId: number, owner: Address): Promise<Address[]> {
  const { factory } = contractsFor(chainId);
  const logs = await publicClient().getLogs({ address: factory, event: parseAbiItem("event VaultOpened(address indexed vault, address indexed owner, bytes32 salt)"), args: { owner }, fromBlock: 0n });
  return logs.map((l) => l.args.vault as Address);
}

export async function tokenBalance(token: Address, vault: Address): Promise<bigint> {
  return (await publicClient().readContract({ address: token, abi: ERC20, functionName: "balanceOf", args: [vault] })) as bigint;
}

export function callData(kind: "withdraw" | "revoke" | "open", a: Record<string, any>, sig: Hex): Hex {
  if (kind === "withdraw") return encodeFunctionData({ abi: FACTORY_ABI, functionName: "withdrawBySig", args: [a.vault, a.token, a.to, a.amount, a.deadline, sig] });
  if (kind === "revoke") return encodeFunctionData({ abi: FACTORY_ABI, functionName: "revokeBySig", args: [a.vault, a.deadline, sig] });
  return encodeFunctionData({ abi: FACTORY_ABI, functionName: "openBySig", args: [a.owner, a.salt, a.policy, a.deadline, sig] });
}
