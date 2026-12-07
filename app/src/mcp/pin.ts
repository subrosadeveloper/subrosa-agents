// Pinned deployment for the hosted MCP server. It must stay EQUAL to the deployment record
// app/deployments/<chainId>.json (test/mcp/config.test.ts). Filled from the Elysium deploy record of
// 2026-12-07; with no record a chain's pin is empty and every deployment-using tool answers NOT_DEPLOYED. After a redeploy (or a timelock change of a
// pinned address), copy the record's "addresses" map here in the same commit.
import { getAddress, type Address } from "viem";

export const PINNED: Record<number, Readonly<Record<string, Address>>> = {
  99901: {
    AgentRegistry: getAddress("0xA8e9B4760239E427DC04EBf8Bd8169c18353A3a0"),
    AgentVaultFactory: getAddress("0x4405a152EA6c833C7Cc3cF04B6F91fb8372a9db1"),
    AgentVaultImplementation: getAddress("0xe4EFb5f4e5D03FC7e89f362C0044b4fe77bECF89"),
    ReceiptBoard: getAddress("0x521b69654607731258FD9e2A90479211bdcb514D"),
    SubscriptionRouter: getAddress("0xC4d29176A0cB8771b184e0ec95BDbc194Dd0a456"),
    UniswapV4Adapter: getAddress("0xd113A5b537618543118F317067EF15a2f96904F4"),
    UniswapV3Adapter: getAddress("0x93d6AcF12a5e3416E12697b98c14f4D0317ab4c6"),
  },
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
