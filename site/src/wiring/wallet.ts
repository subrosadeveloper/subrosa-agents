// The connected wallet. It signs exactly two kinds of thing: the derive message (once) and, for the self-submit exit,
// transactions the user confirms. The wallet address stays in this browser: no function here sends it anywhere.
import type { Address, Hex } from "viem";
import { stringToHex } from "viem";

export interface WalletLike {
  address: Address;
  chainId(): Promise<number>;
  signMessage(message: string): Promise<Hex>;
  switchChain(chainId: number): Promise<void>;
  sendTransaction(tx: { to: Address; data: Hex }): Promise<Hex>;
}

export interface Eip1193 { request(a: { method: string; params?: unknown[] }): Promise<unknown> }

/** The injected (browser extension) wallet, or any EIP-1193 provider (walletconnect.ts passes its provider here). */
export async function injectedWallet(provider: Eip1193 | undefined = (globalThis as { ethereum?: Eip1193 }).ethereum): Promise<WalletLike> {
  if (!provider) throw new Error("no browser wallet found");
  const accounts = (await provider.request({ method: "eth_requestAccounts" })) as Address[];
  const address = accounts[0];
  if (!address) throw new Error("the wallet returned no account");
  return {
    address,
    chainId: async () => Number(await provider.request({ method: "eth_chainId" })),
    signMessage: async (m) => (await provider.request({ method: "personal_sign", params: [stringToHex(m), address] })) as Hex,
    switchChain: async (id) => { await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: `0x${id.toString(16)}` }] }); },
    sendTransaction: async (tx) => (await provider.request({ method: "eth_sendTransaction", params: [{ from: address, to: tx.to, data: tx.data }] })) as Hex,
  };
}

let current: WalletLike | null = null;
export const setWallet = (w: WalletLike | null): void => { current = w; emit(); };
export const getWallet = (): WalletLike | null => current;

const subs = new Set<() => void>();
export const subscribeWallet = (f: () => void): (() => void) => { subs.add(f); return () => { subs.delete(f); }; };
function emit() { for (const f of subs) f(); }
