// Elysium (Kinetiq's Arbitrum Orbit chain that settles to HyperEVM) and the local anvil chain. Ids, public RPCs and
// explorers from docs/research/elysium-facts.md (1.1, 8.1). Gas is native HYPE, 18 decimals (1.2). viem may not list
// these chains, so they are defined here.
import { defineChain } from "viem";

const HYPE = { name: "HYPE", symbol: "HYPE", decimals: 18 } as const;

export const elysium = defineChain({
  id: 99901, name: "Elysium", nativeCurrency: HYPE,
  rpcUrls: { default: { http: ["https://rpc.elysium.kinetiq.xyz"] } },
  blockExplorers: { default: { name: "Elysium explorer", url: "https://elysium.kinetiq.xyz/explorer" } },
});
export const elysiumTestnet = defineChain({
  id: 99801, name: "Elysium Testnet", nativeCurrency: HYPE, testnet: true,
  rpcUrls: { default: { http: ["https://testnet-rpc.elysium.kinetiq.xyz"] } },
  blockExplorers: { default: { name: "Elysium testnet explorer", url: "https://elysium.kinetiq.xyz/testnet-explorer" } },
});
export const anvil = defineChain({ id: 31337, name: "Local anvil", nativeCurrency: HYPE, rpcUrls: { default: { http: ["http://127.0.0.1:8545"] } } });

export const CHAINS = { 99901: elysium, 99801: elysiumTestnet, 31337: anvil } as const;
export const chainName = (id: number): string => (CHAINS as Record<number, { name: string }>)[id]?.name ?? `chain ${id}`;
/** The explorer page for an address on a known chain; null for anvil or an unknown chain. */
export const explorerAddress = (id: number, address: string): string | null => {
  const c = (CHAINS as Record<number, { blockExplorers?: { default: { url: string } } }>)[id];
  return c?.blockExplorers ? `${c.blockExplorers.default.url}/address/${address}` : null;
};
