// R8: addresses come only from the generated contracts.json for the connected chain id. A missing chain is an error,
// never a guess and never a value from a server response.
import type { Address } from "viem";
import json from "../generated/contracts.json";

type Entry = { chainId: number; addresses: Record<string, string>; blocks?: Record<string, number> };

export class ChainMismatch extends Error {
  constructor(readonly chainId: number) { super(`no Subrosa contracts on chain ${chainId}; switch your wallet to a supported network`); }
}

export function contractsFor(chainId: number): { factory: Address; implementation: Address; board: Address; usdc: Address } {
  const e = (json as unknown as Record<string, Entry>)[String(chainId)];
  if (!e) throw new ChainMismatch(chainId);
  const a = e.addresses;
  const get = (k: string) => { if (!a[k]) throw new ChainMismatch(chainId); return a[k] as Address; };
  return { factory: get("AgentVaultFactory"), implementation: get("AgentVaultImplementation"), board: get("ReceiptBoard"), usdc: (a.USDC ?? a.MockUSDC) as Address };
}

export const supportedChains = (): number[] => Object.keys(json).map(Number);

/** Token addresses on a chain, from the same file (every entry that is not core infrastructure). */
export function tokensFor(chainId: number): { symbol: string; address: Address }[] {
  const e = (json as unknown as Record<string, Entry>)[String(chainId)];
  if (!e) throw new ChainMismatch(chainId);
  return Object.entries(e.addresses)
    .filter(([k]) => !/Factory|Registry|Implementation|Board|Router|Adapter|Gateway|Feed/.test(k))
    .map(([k, v]) => ({ symbol: k.replace(/^Mock/, ""), address: v as Address }));
}

/** The block a contract was deployed at on this chain, from the same file. Log scans start here, never at 0 on a real
 * chain: Elysium makes about 6 to 7 blocks a second, so public RPCs refuse a scan from 0 within weeks. Only the local
 * anvil chain (31337) may start at 0; a real chain without a recorded block is an error, not a guess. */
export function deployBlock(chainId: number, name: string): bigint {
  const e = (json as unknown as Record<string, Entry>)[String(chainId)];
  if (!e) throw new ChainMismatch(chainId);
  return pickDeployBlock(e, chainId, name);
}
export function pickDeployBlock(e: Pick<Entry, "blocks">, chainId: number, name: string): bigint {
  const b = e.blocks?.[name];
  if (typeof b === "number" && Number.isSafeInteger(b) && b > 0) return BigInt(b);
  if (chainId === 31337) return 0n;
  throw new Error(`the deployments record has no deploy block for ${name} on chain ${chainId}; refusing to scan from block 0`);
}
