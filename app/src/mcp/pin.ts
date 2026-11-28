// Pinned deployment for the hosted MCP server. It must stay EQUAL to the deployment record
// contracts/deployments/<chainId>.json (test/mcp/pin.test.ts). Before the Elysium deploy there is no 99901 record, so
// the pin is empty and every deployment-using tool answers NOT_DEPLOYED. After the deploy (or a timelock change of a
// pinned address), copy the record's "addresses" map here in the same commit.
import { getAddress, type Address } from "viem";

export const PINNED: Record<number, Readonly<Record<string, Address>>> = {
  99901: {},
};

/** Chain facts the server states (docs/research/elysium-facts.md; USDC equals contracts/script/config/99901.json). */
export const CHAINS: Record<number, { name: string; gas: string; publicRpc: string; explorer: string; usdc: Address | null }> = {
  99901: { name: "Elysium", gas: "HYPE", publicRpc: "https://rpc.elysium.kinetiq.xyz", explorer: "https://elysium.kinetiq.xyz/explorer",
    usdc: getAddress("0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65") },
  31337: { name: "local anvil", gas: "ETH", publicRpc: "http://127.0.0.1:8545", explorer: "", usdc: null },
};

/** The names every deployment-using tool needs. */
export const REQUIRED = ["AgentVaultFactory", "AgentVaultImplementation", "AgentRegistry", "ReceiptBoard"] as const;

export type Deployment = Readonly<Record<string, Address>>;

/** Pinned addresses for a chain, or null when nothing is deployed there (NOT_DEPLOYED). */
export function pinnedDeployment(chainId: number, pins = PINNED): Deployment | null {
  const d = pins[chainId];
  if (!d || REQUIRED.some((n) => !d[n])) return null;
  return d;
}
