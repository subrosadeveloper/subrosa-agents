// End-to-end on a local anvil child process (chain id 99901, Elysium mainnet; random free port): SDK addresses and
// typed data == the contracts; a relayer opens a USDC-only vault and exits it with owner signatures (W1: the vault
// holds USDC and swaps nothing, D45); a signature made for the testnet id 99801 is refused here; an epoch of encrypted
// statements is posted and each holder's proof verifies on-chain.
import { describe, it, expect, beforeAll, afterAll, setDefaultTimeout } from "bun:test";
setDefaultTimeout(120_000);
import { createWalletClient, createPublicClient, http, keccak256, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import fs from "node:fs";
import net from "node:net";
import { spawnAnvil, type AnvilProc } from "../../test-support/spawn-anvil";
import { vaultAddress, openTypedData, withdrawTypedData, ELYSIUM_CHAIN_ID, type Policy } from "../src/vault";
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
let anvil: AnvilProc | undefined;
const port = await freePort();
const rpc = `http://127.0.0.1:${port}`;
const CHAIN_ID = ELYSIUM_CHAIN_ID.mainnet, TESTNET_ID = ELYSIUM_CHAIN_ID.testnet;
anvil = await spawnAnvil(["--chain-id", String(CHAIN_ID), "--port", String(port), "--host", "127.0.0.1", "--hardfork", "cancun", "--silent"]); // dies with this process, kills only its own pid
afterAll(() => { anvil?.kill(); });
const transport = http(rpc);
const chain = { id: CHAIN_ID, name: "elysium-local", nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } } as const;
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
const erc = art("MockERC20").abi, boardAbi = art("ReceiptBoard").abi;
// The USDC mock: MockUSDC once the contracts lane renames it, MockUSDG until then (same 6-decimal ERC-20).
const USDC_MOCK = fs.existsSync(new URL("./fixtures/contracts-src/mocks/MockUSDC.sol", import.meta.url)) || fs.existsSync(new URL("MockUSDC.sol", forgeOut)) ? "MockUSDC" : "MockUSDG";
/** A fixed-$1, 6-decimal listing built from the registry ABI's own asset struct, so it survives field changes. */
function usdcListing(): Record<string, unknown> {
  const fn = regAbi.find((x: any) => x.type === "function" && x.name === "queueAsset");
  const comps: { name: string; type: string }[] = fn.inputs[1].components;
  const v: Record<string, unknown> = {};
  for (const c of comps) v[c.name] = c.type === "bool" ? false : c.type === "address" ? "0x0000000000000000000000000000000000000000" : c.type.startsWith("bytes") ? "0x" + "00".repeat(Number(c.type.slice(5)) || 32) : 0;
  return { ...v, listed: true, fixedUsd: true, decimals: 6 };
}
let registry: Address, factory: Address, impl: Address, usdc: Address, board: Address;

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
  usdc = await deploy(USDC_MOCK);
  board = await deploy("ReceiptBoard");
  await send(0, registry, regAbi, "queueAsset", [usdc, usdcListing()]);
  await warp(86401);
  await send(1, registry, regAbi, "applyAsset", [usdc]);
  factory = await deploy("AgentVaultFactory", [registry]);
  impl = await read(factory, facAbi, "implementation");
}, 120_000);

describe("vault: counterfactual, gasless, policy-bound", () => {
  let vault: Address;
  it("SDK predicts the vault; it can be funded before it exists", async () => {
    vault = vaultAddress(factory, impl, master.address, SALT);
    expect(await read(factory, facAbi, "vaultOf", [master.address, SALT])).toBe(vault);
    await send(0, usdc, art(USDC_MOCK).abi, "mint", [vault, 5_000_000_000n]);
    expect(await pub.getCode({ address: vault })).toBeUndefined();
  });

  it("a relayer opens it with the master's signature (master never needs gas)", async () => {
    const policy: Policy = { agent: agentKey.address, agentUntil: (await now()) + 30n * 86400n, dayCapUsd6: 2_000_000_000n, maxTradeUsd6: 1_000_000_000n, maxSlippageBps: 100 };
    const deadline = (await now()) + 3600n;
    const acct = privateKeyToAccount(master.privateKey);
    // a signature for the Elysium testnet id names another domain, so it opens nothing on 99901
    const wrong = await acct.signTypedData(openTypedData(factory, TESTNET_ID, master.address, SALT, policy, 0n, deadline) as any);
    const refused = await wallet(2).writeContract({ address: factory, abi: facAbi, functionName: "openBySig", args: [master.address, SALT, policy, deadline, wrong], chain, account: A[2], gas: 3_000_000n }).catch(() => null);
    if (refused) expect((await pub.waitForTransactionReceipt({ hash: refused })).status).toBe("reverted");
    expect(await pub.getCode({ address: vault })).toBeUndefined();
    const sig = await acct.signTypedData(openTypedData(factory, CHAIN_ID, master.address, SALT, policy, 0n, deadline) as any);
    await send(2, factory, facAbi, "openBySig", [master.address, SALT, policy, deadline, sig]);
    expect(await read(vault, vAbi, "owner")).toBe(master.address);
    expect(await pub.getBalance({ address: master.address })).toBe(0n);
  });

  it("the master exits its USDC through a relayer, gasless", async () => {
    const to = userWallet.address, deadline = (await now()) + 3600n;
    const sig = await privateKeyToAccount(master.privateKey).signTypedData(withdrawTypedData(factory, CHAIN_ID, vault, usdc, to, 2n ** 256n - 1n, 1n, deadline) as any);
    await send(3, factory, facAbi, "withdrawBySig", [vault, usdc, to, 2n ** 256n - 1n, deadline, sig]);
    expect(await read(usdc, erc, "balanceOf", [to])).toBe(5_000_000_000n);
    expect(await read(usdc, erc, "balanceOf", [vault])).toBe(0n);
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
