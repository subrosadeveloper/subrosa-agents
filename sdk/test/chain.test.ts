// End-to-end on a local anvil child process (chain id 4663, random free port): SDK addresses and typed data == the contracts;
// a relayer opens a vault and exits it with owner signatures; the agent trades inside policy; an epoch of
// encrypted statements is posted and each holder's proof verifies on-chain.
import { describe, it, expect, beforeAll, afterAll, setDefaultTimeout } from "bun:test";
setDefaultTimeout(120_000);
import { createWalletClient, createPublicClient, http, keccak256, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import fs from "node:fs";
import net from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import { vaultAddress, openTypedData, withdrawTypedData, type Policy } from "../src/vault";
import { buildEpoch, newRecipientKey, open as openSealed, type Statement } from "../src/receipts";
import { rootFromSignature, deriveMaster, receiptSecret } from "../src/derive";
import { rng } from "../src/rng";

// Artifacts: forge output from backend/contracts/out when it exists (todo 01), else the solc-js fallback in test/out.
const forgeOut = new URL("../../contracts/out/", import.meta.url);
function art(n: string): { abi: any; bytecode: Hex } {
  const f = new URL(`${n}.sol/${n}.json`, forgeOut);
  if (fs.existsSync(f)) { const j = JSON.parse(fs.readFileSync(f, "utf8")); return { abi: j.abi, bytecode: j.bytecode.object }; }
  return JSON.parse(fs.readFileSync(new URL(`./out/${n}.json`, import.meta.url), "utf8"));
}
const freePort = () => new Promise<number>((res, rej) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); s.on("error", rej); });
let anvil: ChildProcess | undefined;
const port = await freePort();
const rpc = `http://127.0.0.1:${port}`;
anvil = spawn(process.env.ANVIL_BIN || `${process.env.HOME}/.foundry/bin/anvil`, ["--chain-id", "4663", "--port", String(port), "--host", "127.0.0.1", "--hardfork", "shanghai", "--silent"], { stdio: "ignore" });
afterAll(() => { anvil?.kill("SIGTERM"); }); // only the PID we started
const transport = http(rpc);
const chain = { id: 4663, name: "rhc-local", nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } } as const;
const pub = createPublicClient({ chain, transport, pollingInterval: 20 });
let A: Address[] = [];
const wallet = (i: number) => createWalletClient({ chain, transport, pollingInterval: 20, account: A[i] });
async function deploy(name: string, args: unknown[] = []) {
  const { abi, bytecode } = art(name);
  const r = await pub.waitForTransactionReceipt({ hash: await wallet(0).deployContract({ abi, bytecode, args, gas: 8_000_000n } as any) });
  return r.contractAddress!;
}
async function send(i: number, address: Address, abi: any, functionName: string, args: unknown[] = []) {
  const r = await pub.waitForTransactionReceipt({ hash: await wallet(i).writeContract({ address, abi, functionName, args, chain, account: A[i], gas: 3_000_000n }) });
  if (r.status !== "success") throw new Error(`${functionName} reverted`);
}
const read = (address: Address, abi: any, functionName: string, args: unknown[] = []) => pub.readContract({ address, abi, functionName, args }) as Promise<any>;
const rawReq = (method: string, params: unknown[] = []) => pub.request({ method, params } as any);
const warp = async (s: number) => { await rawReq("evm_increaseTime", [s]); await rawReq("evm_mine"); };
const now = async () => (await pub.getBlock()).timestamp;

const regAbi = art("AgentRegistry").abi, facAbi = art("AgentVaultFactory").abi, vAbi = art("AgentVault").abi;
const erc = art("MockERC20").abi, adAbi = art("MockSwapAdapter").abi, aggAbi = art("MockAggregator").abi, boardAbi = art("ReceiptBoard").abi;
let registry: Address, factory: Address, impl: Address, usdg: Address, nvda: Address, feed: Address, adapter: Address, board: Address;

// the user's wallet derives a fresh master; the agent is a separate (enclave) key
const userWallet = privateKeyToAccount(("0x" + "42".repeat(32)) as Hex);
let root: Hex, master: ReturnType<typeof deriveMaster>;
const agentKey = privateKeyToAccount(("0x" + "a9".repeat(32)) as Hex);
const SALT = keccak256(toHex("strategy:weekend-hedge"));

beforeAll(async () => {
  for (let i = 0; i < 100; i++) { try { await pub.getChainId(); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  A = (await pub.request({ method: "eth_accounts" } as any)) as Address[];
  root = rootFromSignature(await userWallet.signMessage({ message: "derive" }));
  master = deriveMaster(root, 0);
  registry = await deploy("AgentRegistry", [A[0], 86400n]);
  usdg = await deploy("MockUSDG");
  nvda = await deploy("MockStock", ["NVDA"]);
  feed = await deploy("MockAggregator", ["NVDA / USD"]);
  adapter = await deploy("MockSwapAdapter");
  board = await deploy("ReceiptBoard");
  await send(0, feed, aggAbi, "pushNow", [200n * 10n ** 8n]);
  await send(0, registry, regAbi, "queueAsset", [usdg, { listed: true, fixedUsd: true, isStock: false, multiplierEmbedded: false, decimals: 6, maxStale: 0, actionGuard: 0, feed: "0x0000000000000000000000000000000000000000" }]);
  await send(0, registry, regAbi, "queueAsset", [nvda, { listed: true, fixedUsd: false, isStock: true, multiplierEmbedded: true, decimals: 18, maxStale: 93600, actionGuard: 86400, feed }]);
  await send(0, registry, regAbi, "queueAdapter", [adapter]);
  await warp(86401);
  for (const t of [usdg, nvda]) await send(1, registry, regAbi, "applyAsset", [t]);
  await send(1, registry, regAbi, "applyAdapter", [adapter]);
  await send(0, feed, aggAbi, "pushNow", [200n * 10n ** 8n]);
  factory = await deploy("AgentVaultFactory", [registry]);
  impl = await read(factory, facAbi, "implementation");
  await send(0, nvda, erc, "mint", [adapter, 10n ** 22n]);
  await send(0, adapter, adAbi, "setRate", [usdg, nvda, 5n * 10n ** 27n]);
}, 120_000);

describe("vault: counterfactual, gasless, policy-bound", () => {
  let vault: Address;
  it("SDK predicts the vault; it can be funded before it exists", async () => {
    vault = vaultAddress(factory, impl, master.address, SALT);
    expect(await read(factory, facAbi, "vaultOf", [master.address, SALT])).toBe(vault);
    await send(0, usdg, art("MockUSDG").abi, "mint", [vault, 5_000_000_000n]);
    expect(await pub.getCode({ address: vault })).toBeUndefined();
  });

  it("a relayer opens it with the master's signature (master never needs gas)", async () => {
    const policy: Policy = { agent: agentKey.address, agentUntil: (await now()) + 30n * 86400n, dayCapUsd6: 2_000_000_000n, maxTradeUsd6: 1_000_000_000n, maxSlippageBps: 100 };
    const deadline = (await now()) + 3600n;
    const acct = privateKeyToAccount(master.privateKey);
    const sig = await acct.signTypedData(openTypedData(factory, 4663, master.address, SALT, policy, 0n, deadline) as any);
    await send(2, factory, facAbi, "openBySig", [master.address, SALT, policy, deadline, sig]);
    expect(await read(vault, vAbi, "owner")).toBe(master.address);
    expect(await pub.getBalance({ address: master.address })).toBe(0n);
  });

  it("the agent trades inside policy, and the master exits through a relayer", async () => {
    // fund the agent key with gas only (it never holds user funds)
    await pub.waitForTransactionReceipt({ hash: await wallet(0).sendTransaction({ to: agentKey.address, value: 10n ** 18n, account: A[0], chain }) });
    const agentWallet = createWalletClient({ chain, transport, pollingInterval: 20, account: agentKey });
    const h = await agentWallet.writeContract({ address: vault, abi: vAbi, functionName: "swap", args: [adapter, usdg, nvda, 1_000_000_000n, "0x"], gas: 1_000_000n });
    expect((await pub.waitForTransactionReceipt({ hash: h })).status).toBe("success");
    expect(await read(nvda, erc, "balanceOf", [vault])).toBe(5n * 10n ** 18n);
    const big = await agentWallet.writeContract({ address: vault, abi: vAbi, functionName: "swap", args: [adapter, usdg, nvda, 1_500_000_000n, "0x"], gas: 1_000_000n }).catch(() => null);
    if (big) expect((await pub.waitForTransactionReceipt({ hash: big })).status).toBe("reverted");

    const to = userWallet.address, deadline = (await now()) + 3600n;
    const sig = await privateKeyToAccount(master.privateKey).signTypedData(withdrawTypedData(factory, 4663, vault, nvda, to, 2n ** 256n - 1n, 1n, deadline) as any);
    await send(3, factory, facAbi, "withdrawBySig", [vault, nvda, to, 2n ** 256n - 1n, deadline, sig]);
    expect(await read(nvda, erc, "balanceOf", [to])).toBe(5n * 10n ** 18n);
  });
});

describe("receipts: encrypted statements, one public root", () => {
  it("each holder proves their own statement against the on-chain root", async () => {
    const reporter = A[1];
    await send(0, board, boardAbi, "openBook", [keccak256(toHex("book-1")), reporter, keccak256(toHex("compose-hash")), 86400n]);
    const bookId = await read(board, boardAbi, "bookId", [A[0], keccak256(toHex("book-1"))]);
    const holders = [0, 1, 2, 3, 4, 5, 6].map((i) => ({ key: newRecipientKey(), secret: receiptSecret(root, i), statement: { epoch: 1, account: `m${i}`, navUsd: 1000 * i, pnlUsd: i, positions: [], fills: [] } as Statement }));
    const ep = buildEpoch(bookId, 1, holders.map((h) => ({ secret: h.secret, recipientPublicKey: h.key.publicKey, statement: h.statement })), rng("epoch-1"));
    await send(1, board, boardAbi, "post", [bookId, 1n, ep.root, ep.dataHash, ep.count]);
    for (const h of holders) {
      const mine = ep.items.find((x) => x.tag === keccak256(h.secret))!;
      expect(openSealed(mine.sealed, h.key.privateKey).navUsd).toBe(h.statement.navUsd);
      expect(await read(board, boardAbi, "verify", [bookId, 1n, mine.tag, mine.payloadHash, mine.proof])).toBe(true);
    }
    const x = ep.items[0];
    expect(await read(board, boardAbi, "verify", [bookId, 1n, x.tag, keccak256(toHex("edited")), x.proof])).toBe(false);
  });
});
