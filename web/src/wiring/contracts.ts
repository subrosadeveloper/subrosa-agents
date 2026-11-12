// R8: addresses come only from the generated contracts.json for the connected chain id. A missing chain is an error,
// never a guess and never a value from a server response.
import type { Address } from "viem";
import json from "../generated/contracts.json";

type Entry = { chainId: number; addresses: Record<string, string>; blocks?: Record<string, number> };

export class ChainMismatch extends Error {
  constructor(readonly chainId: number) { super(`no Subrosa contracts on chain ${chainId}; switch your wallet to a supported network`); }
}

export function contractsFor(chainId: number): { factory: Address; implementation: Address; board: Address; usdg: Address } {
  const e = (json as unknown as Record<string, Entry>)[String(chainId)];
  if (!e) throw new ChainMismatch(chainId);
  const a = e.addresses;
  const get = (k: string) => { if (!a[k]) throw new ChainMismatch(chainId); return a[k] as Address; };
  return { factory: get("AgentVaultFactory"), implementation: get("AgentVaultImplementation"), board: get("ReceiptBoard"), usdg: (a.USDG ?? a.MockUSDG) as Address };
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

/** The block a contract was deployed at on this chain, from the same file; 0 when the file does not record it. */
export function deployBlock(chainId: number, name: string): bigint {
  const e = (json as unknown as Record<string, Entry>)[String(chainId)];
  if (!e) throw new ChainMismatch(chainId);
  const b = e.blocks?.[name];
  return typeof b === "number" && Number.isSafeInteger(b) && b > 0 ? BigInt(b) : 0n;
}
