// MCP test harness: a local anvil on a free port in 48400-48499 (only the PID we started is ever stopped), the
// Subrosa contracts deployed from the forge artifacts (contracts/out), a receipt book with one posted root, and an
// owner that is an impersonated fresh address (no key anywhere). Every send goes to this local anvil only.
import net from "node:net";
import { randomBytes } from "node:crypto";
import { createPublicClient, createWalletClient, getAddress, http, keccak256, toHex, type Address, type Hex, type PublicClient } from "viem";
import { spawnAnvil, type AnvilProc } from "../support/spawn-anvil";
import { art, deployStack, type Chain } from "../relayer/helpers";
import { loadConfig, type McpConfig } from "../../src/mcp/config";
import { makeTools, type ToolDef } from "../../src/mcp/tools";
import { createHandler } from "../../src/mcp/http";
import type { Deployment } from "../../src/mcp/pin";

const inUse = (port: number) => new Promise<boolean>((res) => {
  const s = net.createServer(); s.once("error", () => res(true)); s.listen(port, "127.0.0.1", () => s.close(() => res(false)));
});
/** A free port in [from, to], starting at a random offset so parallel files rarely collide. */
export async function portIn(from = 48400, to = 48499): Promise<number> {
  const span = to - from + 1, start = Math.floor(Math.random() * span);
  for (let i = 0; i < span; i++) { const p = from + ((start + i) % span); if (!(await inUse(p))) return p; }
  throw new Error("no free port in range");
}

export async function startChain(from = 48400, to = 48449): Promise<Chain> {
  const port = await portIn(from, to);
  const rpc = `http://127.0.0.1:${port}`;
  const proc: AnvilProc = await spawnAnvil(["--chain-id", "31337", "--port", String(port), "--host", "127.0.0.1", "--accounts", "1", "--silent"]);
  const pub = createPublicClient({ transport: http(rpc), pollingInterval: 20 });
  for (let i = 0; i < 150; i++) { try { await pub.getChainId(); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const rpcReq = (method: string, params: unknown[] = []) => pub.request({ method, params } as any) as Promise<any>;
  const [deployer] = (await rpcReq("eth_accounts")) as Address[];
  return { rpc, port, proc, pub, rpcReq, deployer, kill: () => proc.kill() };
}

export interface World { ch: Chain; dep: Deployment; token: Address; bookId: Hex; root: Hex; reporter: Address }

export async function deployWorld(ch: Chain): Promise<World> {
  const st = await deployStack(ch);
  const pub = ch.pub as PublicClient;
  const impl = getAddress(await pub.readContract({ address: st.factory, abi: art("AgentVaultFactory").abi, functionName: "implementation" }) as Address);
  const w = createWalletClient({ transport: http(ch.rpc), account: ch.deployer, chain: null as any });
  const b = art("ReceiptBoard");
  const h = await w.deployContract({ abi: b.abi, bytecode: b.bytecode, account: ch.deployer, chain: null, gas: 5_000_000n } as any);
  const board = getAddress((await pub.waitForTransactionReceipt({ hash: h })).contractAddress!);
  const reporter = await actor(ch);
  const salt = keccak256(toHex("subrosa-receipts-v1"));
  await send(ch, ch.deployer, board, b.abi, "openBook", [salt, reporter, toHex(randomBytes(32)), 86400n]);
  const bookId = await pub.readContract({ address: board, abi: b.abi, functionName: "bookId", args: [ch.deployer, salt] }) as Hex;
  const root = toHex(randomBytes(32));
  await send(ch, reporter, board, b.abi, "post", [bookId, 1n, root, toHex(randomBytes(32)), 3]);
  const dep: Deployment = { AgentRegistry: getAddress(st.registry), AgentVaultFactory: getAddress(st.factory), AgentVaultImplementation: impl, ReceiptBoard: board, MockUSDC: getAddress(st.token) };
  return { ch, dep, token: getAddress(st.token), bookId, root, reporter };
}

/** A fresh impersonated address with gas on the local anvil (no key exists for it). */
export async function actor(ch: Chain): Promise<Address> {
  const a = getAddress(toHex(randomBytes(20)));
  await ch.rpcReq("anvil_impersonateAccount", [a]);
  await ch.rpcReq("anvil_setBalance", [a, "0x56BC75E2D63100000"]);
  return a;
}

export async function send(ch: Chain, from: Address, to: Address, abi: any, functionName: string, args: unknown[]) {
  const w = createWalletClient({ transport: http(ch.rpc), account: from, chain: null as any });
  const hash = await w.writeContract({ address: to, abi, functionName, args, account: from, chain: null, gas: 3_000_000n } as any);
  const r = await (ch.pub as PublicClient).waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${functionName} reverted`);
  return r;
}

/** Sends a prepared (unsigned) transaction from its `from` (impersonated) on the local anvil, as the owner's wallet would. */
export async function sendPrepared(ch: Chain, tx: { from: Address; to: Address; data: Hex; value: string; gas: string | null; chainId: number }) {
  const hash = await ch.rpcReq("eth_sendTransaction", [{ from: tx.from, to: tx.to, data: tx.data, value: tx.value, ...(tx.gas ? { gas: tx.gas } : {}) }]);
  return (ch.pub as PublicClient).waitForTransactionReceipt({ hash });
}

export function devConfig(rpc: string, dep: Deployment | null, extra: Record<string, string> = {}): McpConfig {
  const cfg = loadConfig({ MCP_PUBLIC: "1", MCP_CHAIN_ID: "31337", MCP_RPC_URL: rpc, MCP_DEPLOYED_SHA: "abcdef1", ...extra });
  return { ...cfg, deployment: dep };
}

export interface Client { call(name: string, args?: unknown): Promise<any>; rpc(body: unknown, headers?: Record<string, string>, remote?: string): Promise<Response>; tools: ToolDef[] }

export function client(cfg: McpConfig, deps: Partial<Parameters<typeof makeTools>[0]> = {}): Client {
  const tools = makeTools({ cfg, ...deps });
  const handle = createHandler({ cfg, tools });
  let id = 0;
  const rpc = (body: unknown, headers: Record<string, string> = {}, remote = "127.0.0.9") =>
    handle(new Request("http://127.0.0.1:3102/mcp", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }), remote);
  return {
    tools, rpc,
    async call(name, args = {}) {
      const r = await rpc({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }, {}, `10.0.${id >> 8}.${id & 255}`);
      const j: any = await r.json();
      if (j.error) throw new Error(`rpc error ${j.error.message}`);
      return j.result.structuredContent;
    },
  };
}
