// Test doubles for the phone e2e: an injected wallet and route mocks for every service and the chain RPC.
import type { Page, Route } from "@playwright/test";
import { encodeAbiParameters, encodeEventTopics, parseAbiItem, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "node:fs";
import { MOCK } from "../playwright.config";

const contracts = JSON.parse(readFileSync(new URL("../src/generated/contracts.json", import.meta.url), "utf8"));
const A = (contracts as unknown as Record<string, { addresses: Record<string, Address> }>)["31337"].addresses;
export const FACTORY = A.AgentVaultFactory;
export const USDC = A.MockUSDC;
export const VAULT: Address = "0x00000000000000000000000000000000000a11ce";
export const DEST: Address = "0x00000000000000000000000000000000000dead1";
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,POST,OPTIONS" };

export const walletAccount = privateKeyToAccount(generatePrivateKey());

/** window.ethereum for chain 31337. personal_sign is signed in node with a throwaway key; calls are counted on window.
 * With `announce` the same provider also announces itself by EIP-6963 under that name, and is not put on
 * window.ethereum (so the picker can only find it through the announcement). */
export async function injectWallet(page: Page, announce?: { name: string; rdns: string }) {
  await page.exposeFunction("__walletSign", (hex: Hex) => walletAccount.signMessage({ message: { raw: hex } }));
  await page.addInitScript(([address, ann]: [string, { name: string; rdns: string } | null]) => {
    const w = window as unknown as { __calls: Record<string, number>; __walletSign: (h: string) => Promise<string>; ethereum: unknown };
    w.__calls = {};
    const provider = {
      request: async ({ method, params }: { method: string; params?: unknown[] }) => {
        w.__calls[method] = (w.__calls[method] ?? 0) + 1;
        if (method === "eth_requestAccounts" || method === "eth_accounts") return [address];
        if (method === "eth_chainId") return "0x7a69";
        if (method === "personal_sign") return w.__walletSign((params as string[])[0]);
        if (method === "eth_sendTransaction") return "0x" + "cd".repeat(32);
        throw new Error("unsupported " + method);
      },
    };
    if (!ann) { w.ethereum = provider; return; }
    const icon = "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" rx="6" fill="#e2761b"/></svg>');
    const detail = Object.freeze({ info: { uuid: "e2e-0000-6963", name: ann.name, icon, rdns: ann.rdns }, provider });
    const send = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
    window.addEventListener("eip6963:requestProvider", send);
    send();
  }, [walletAccount.address, announce ?? null] as [string, { name: string; rdns: string } | null]);
}
export const walletCalls = (page: Page, method: string) => page.evaluate((m) => (window as unknown as { __calls: Record<string, number> }).__calls[m] ?? 0, method);

export interface Seen { method: string; url: string; body: string }
export interface Mocks { seen: Seen[]; bodies(host: string): string[] }

const uint = (n: bigint) => encodeAbiParameters([{ type: "uint256" }], [n]);
const vaultOpened = parseAbiItem("event VaultOpened(address indexed vault, address indexed owner, bytes32 salt)");

export interface Opts {
  /** services that are completely unreachable */
  down?: ("enclave" | "statements" | "hl")[];
  /** answer the n-th relay POST (0-based) with this error code instead of accepting it */
  relayFail?: Record<number, { status: number; code: string }>;
  usdc?: bigint;
}

export async function mockWorld(page: Page, o: Opts = {}): Promise<Mocks> {
  const seen: Seen[] = [];
  let relayN = 0;
  let firstOwner: Address | undefined;
  const reply = (r: Route, json: unknown, status = 200) => r.fulfill({ status, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify(json) });
  const guard = (host: string, down: boolean, handler: (r: Route, url: URL, method: string, body: string) => Promise<void>) =>
    page.route(`http://${host}/**`, async (r) => {
      const req = r.request();
      if (req.method() === "OPTIONS") return r.fulfill({ status: 204, headers: CORS });
      seen.push({ method: req.method(), url: req.url(), body: req.postData() ?? "" });
      if (down) return r.abort("connectionrefused");
      return handler(r, new URL(req.url()), req.method(), req.postData() ?? "");
    });
  const down = new Set(o.down ?? []);

  await guard("rpc.e2e.test", false, async (r, _u, _m, body) => {
    const q = JSON.parse(body) as { id: number; method: string; params: unknown[] } | { id: number; method: string; params: unknown[] }[];
    const one = (x: { id: number; method: string; params: unknown[] }) => {
      let result: unknown = "0x";
      if (x.method === "eth_chainId") result = "0x7a69";
      else if (x.method === "eth_blockNumber") result = "0x10";
      else if (x.method === "eth_getLogs") {
        // only the factory's VaultOpened lookups own a vault; other log reads (the plan router's Paid events) find none
        const addr = String((x.params[0] as { address?: string }).address ?? "").toLowerCase();
        if (addr !== FACTORY.toLowerCase()) return { jsonrpc: "2.0", id: x.id, result: [] };
        const owner = ownerOf(x.params);
        firstOwner ??= owner; // only the first account has a vault
        const topics = encodeEventTopics({ abi: [vaultOpened], eventName: "VaultOpened", args: { vault: VAULT, owner } });
        result = owner !== firstOwner ? [] : [{ address: FACTORY, topics, data: encodeAbiParameters([{ type: "bytes32" }], ["0x" + "11".repeat(32) as Hex]), blockNumber: "0x2", transactionHash: "0x" + "ee".repeat(32), transactionIndex: "0x0", blockHash: "0x" + "ff".repeat(32), logIndex: "0x0", removed: false }];
      } else if (x.method === "eth_call") {
        const c = x.params[0] as { to: string; data?: string; input?: string };
        const data = (c.data ?? c.input ?? "").toLowerCase();
        if (data.startsWith("0x70a08231")) result = uint(c.to.toLowerCase() === USDC.toLowerCase() ? (o.usdc ?? 5_000_000n) : 0n); // balanceOf
        else if (data.startsWith("0x0505c8c9")) result = encodeAbiParameters([{ type: "address" }, { type: "uint64" }, { type: "uint64" }, { type: "uint64" }, { type: "uint16" }], ["0x00000000000000000000000000000000000a9e17", 1n, 0n, 0n, 100]); // policy(): an agent to revoke
        else result = uint(0n); // nonces, hlAccount()
      }
      return { jsonrpc: "2.0", id: x.id, result };
    };
    return reply(r, Array.isArray(q) ? q.map(one) : one(q));
  });
  // the chain log filter names the owner as topic 2; echo it back so the vault belongs to whoever asked
  function ownerOf(params: unknown[]): Address {
    const t = (params[0] as { topics?: (string | null)[] }).topics?.[2];
    return (t ? "0x" + t.slice(26) : walletAccount.address) as Address;
  }

  // the seat contract: an owner's call must name the enclave's epoch; a page that does not know it yet is told once
  // (401 stale_ts with the time, the epoch and the floor) and sends the call again
  const EPOCH = "e2e0.0000002a.0";
  await guard("enclave.e2e.test", down.has("enclave"), async (r, u, m) => {
    const h = r.request().headers();
    if (!/^[0-9a-f]{64}$/.test(h["x-subrosa-mac"] ?? "") || h["x-subrosa-sig"]) return reply(r, { error: "unauthorized" }, 401);
    if (h["x-subrosa-epoch"] !== EPOCH) return reply(r, { error: "stale_ts", now: Date.now(), epoch: EPOCH, after: Date.now() - 1_000 }, 401);
    if (u.pathname.endsWith("/status")) return reply(r, { killed: false, mandateHash: null, nextRunAt: null, keyExpiries: [] });
    if (u.pathname.endsWith("/mandate")) return reply(r, { mandateHash: "0x" + "ab".repeat(32) });
    if (u.pathname.endsWith("/reduce-only")) return reply(r, { ok: true });
    return reply(r, { ok: true, m });
  });
  await guard("statements.e2e.test", down.has("statements"), async (r) => reply(r, {}, 404));
  await guard("hl.e2e.test", down.has("hl"), async (r) => reply(r, { withdrawable: "0" }));
  await guard("relayer.e2e.test", false, async (r, u, m) => {
    if (u.pathname.endsWith("/health")) return reply(r, { ok: true });
    if (m === "POST") {
      const n = relayN++;
      const f = o.relayFail?.[n];
      if (f) return reply(r, { code: f.code }, f.status);
      return reply(r, { id: `job${n}`, state: "queued" });
    }
    return reply(r, { state: "mined", txHash: "0x" + "dd".repeat(32) });
  });
  return { seen, bodies: (host) => seen.filter((s) => s.url.includes(host)).map((s) => s.body) };
}
export { toHex };
