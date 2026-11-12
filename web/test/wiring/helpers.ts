import { vi } from "vitest";
import type { Address, Hex } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { setWallet, type WalletLike } from "../../src/wiring/wallet";
import { clear } from "../../src/wiring/session";

export const WALLET_KEY = generatePrivateKey();
export const walletAccount = privateKeyToAccount(WALLET_KEY);
export const WALLET: Address = walletAccount.address;

export function fakeWallet(chainId = 31337) {
  const calls = { sign: 0, sent: [] as { to: Address; data: Hex }[], switched: [] as number[] };
  let sig: Hex | null = null;
  const w: WalletLike = {
    address: WALLET,
    chainId: async () => chainId,
    signMessage: async (m) => { calls.sign++; sig = await walletAccount.signMessage({ message: m }); return sig; },
    switchChain: async (id) => { calls.switched.push(id); chainId = id; },
    sendTransaction: async (tx) => { calls.sent.push(tx); return ("0x" + "ab".repeat(32)) as Hex; },
  };
  return { w, calls, lastSig: () => sig };
}

export function setup(chainId = 31337) {
  clear();
  const f = fakeWallet(chainId);
  setWallet(f.w);
  vi.stubEnv("VITE_ENCLAVE_URL", "http://enclave.test");
  vi.stubEnv("VITE_RELAYER_URL", "http://relayer.test");
  vi.stubEnv("VITE_STATEMENTS_URL", "http://statements.test");
  vi.stubEnv("VITE_REGION_URL", "http://region.test");
  vi.stubEnv("VITE_RPC_URL", "http://rpc.test");
  return f;
}

export interface Seen { url: string; method: string; headers: Record<string, string>; body: string }
export function mockFetch(handler: (s: Seen) => unknown | Promise<unknown>) {
  const seen: Seen[] = [];
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const s: Seen = { url: String(input), method: init?.method ?? "GET", headers: Object.fromEntries(Object.entries((init?.headers as Record<string, string>) ?? {})), body: typeof init?.body === "string" ? init.body : "" };
    seen.push(s);
    const r = (await handler(s)) as { status?: number; json?: unknown } | undefined;
    return new Response(JSON.stringify(r?.json ?? {}), { status: r?.status ?? 200, headers: { "content-type": "application/json" } });
  });
  return { seen, spy };
}
export const everything = (seen: Seen[]) => seen.map((s) => `${s.url}\n${JSON.stringify(s.headers)}\n${s.body}`).join("\n").toLowerCase();
