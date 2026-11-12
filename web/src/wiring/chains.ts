// Robinhood Chain and the local anvil chain, from docs/research/chain-facts.md (ids and public RPCs). viem may not list
// chain 4663, so they are defined here.
import { defineChain } from "viem";

export const robinhood = defineChain({ id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } } });
export const robinhoodTestnet = defineChain({ id: 46630, name: "Robinhood Chain Testnet", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: ["https://rpc.testnet.chain.robinhood.com"] } } });
export const anvil = defineChain({ id: 31337, name: "Local anvil", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: ["http://127.0.0.1:8545"] } } });

export const CHAINS = { 4663: robinhood, 46630: robinhoodTestnet, 31337: anvil } as const;
export const chainName = (id: number): string => (CHAINS as Record<number, { name: string }>)[id]?.name ?? `chain ${id}`;
