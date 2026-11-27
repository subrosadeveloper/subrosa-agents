// Fork-side helpers for the demo videos. Every call goes to the local anvil (VIDEO_RPC, 127.0.0.1, chain 31337);
// anything else is refused before the first request. Keys are throwaway test keys made in memory for one run.
import { createPublicClient, createWalletClient, defineChain, encodeFunctionData, http, parseAbi, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DERIVE_MESSAGE, deriveMaster, receiptSecret, rootFromSignature } from "../../sdk/src/derive";
import { statementKeyPair } from "../../sdk/src/statementkey";
import { buildEpoch } from "../../sdk/src/receipts";
import { openTypedData, vaultAddress, type Policy } from "../../sdk/src/vault";
import { subrosa as brand } from "../../sdk/src/brands/subrosa.config";

export const RPC = process.env.VIDEO_RPC ?? "";
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(RPC)) throw new Error("VIDEO_RPC must be a local anvil (http://127.0.0.1:<port>)");
export const CHAIN = defineChain({ id: 31337, name: "Local fork of Elysium", nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const pub = createPublicClient({ chain: CHAIN, transport: http(RPC) });

const PROFILE = JSON.parse(readFileSync(process.env.VIDEO_CONTRACTS ?? "", "utf8"))["31337"].addresses as Record<string, Address>;
export const USDC = PROFILE.USDC, FACTORY = PROFILE.AgentVaultFactory, IMPL = PROFILE.AgentVaultImplementation, BOARD = PROFILE.ReceiptBoard;
const BOOK = process.env.VIDEO_BOOK as Hex;
const RELAYER = process.env.VIDEO_RELAYER_URL ?? "";
const STATE = process.env.VIDEO_STATE_DIR ?? "";

const ERC20 = parseAbi(["function transfer(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)"]);
const BRIDGED = parseAbi(["function l2Gateway() view returns (address)", "function bridgeMint(address,uint256)"]);
const FAC = parseAbi(["function nonces(address) view returns (uint256)"]);
const BOARD_ABI = parseAbi(["function post(bytes32 id, uint64 epoch, bytes32 root, bytes32 dataHash, uint32 leaves)", "function books(bytes32) view returns (address admin, address reporter, bytes32 attestation, uint64 lastEpoch, uint64 rotationDelay)"]);

async function rpc(method: string, params: unknown[]) {
  const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = (await r.json()) as { result?: unknown; error?: { message: string } };
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}
async function check() { if ((await pub.getChainId()) !== 31337) throw new Error("not chain 31337"); }

/** An impersonated send on the fork (anvil only; refused by any real node). */
async function asSender(from: Address, to: Address, data: Hex) {
  await check();
  await rpc("anvil_setBalance", [from, "0xd3c21bcecceda1000000"]); // 1,000,000 test HYPE, fork only
  if ((await pub.getBalance({ address: from })) === 0n) throw new Error(`no gas for ${from}`);
  await rpc("anvil_impersonateAccount", [from]);
  try {
    const hash = (await rpc("eth_sendTransaction", [{ from, to, data, gas: "0x1e8480" }])) as Hex;
    const rc = await pub.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error(`send from ${from} reverted`);
  } finally { await rpc("anvil_stopImpersonatingAccount", [from]); }
}

export function newUser(): PrivateKeyAccount { return privateKeyToAccount(generatePrivateKey()); }

/** Gas and USDC for the test wallet: the bridged USDC's own L2 gateway mints it (impersonated, fork only), as a deposit would. */
export async function fundUser(a: Address, usdc6: bigint) {
  await check();
  await rpc("anvil_setBalance", [a, "0x8ac7230489e80000"]);
  const gw = (await pub.readContract({ address: USDC, abi: BRIDGED, functionName: "l2Gateway" })) as Address;
  await asSender(gw, USDC, encodeFunctionData({ abi: BRIDGED, functionName: "bridgeMint", args: [a, usdc6] }));
}

export const usdcOf = async (a: Address) => (await pub.readContract({ address: USDC, abi: ERC20, functionName: "balanceOf", args: [a] })) as bigint;
export const depositData = (to: Address, amount: bigint) => encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [to, amount] });

/** The same root the page derives from the wallet's one signature (deterministic signatures). */
export async function rootOf(user: PrivateKeyAccount): Promise<Hex> {
  return rootFromSignature(await user.signMessage({ message: DERIVE_MESSAGE(brand.name) }));
}
export async function master0(user: PrivateKeyAccount) {
  const m = deriveMaster(await rootOf(user), 0);
  return { address: m.address, account: privateKeyToAccount(m.privateKey as Hex) };
}

/** Opens account 1's vault the way the app's openVault does: the master signs openBySig, the real relayer sends it. */
const SALT = ("0x" + "00".repeat(31) + "01") as Hex;
/** Account 1's vault address before it exists (fixed by owner and salt): the relayer opens only funded vaults. */
export async function predictedVault(user: PrivateKeyAccount): Promise<Address> { return vaultAddress(FACTORY, IMPL, (await master0(user)).address, SALT); }
export async function openVaultViaRelayer(user: PrivateKeyAccount): Promise<Address> {
  await check();
  const m = await master0(user);
  const salt = SALT;
  const policy: Policy = { agent: "0x0000000000000000000000000000000000000000", agentUntil: 0n, dayCapUsd6: 2_000_000_000n, maxTradeUsd6: 500_000_000n, maxSlippageBps: 100 };
  const nonce = (await pub.readContract({ address: FACTORY, abi: FAC, functionName: "nonces", args: [m.address] })) as bigint;
  const now = BigInt((await pub.getBlock()).timestamp);
  const deadline = now + 3600n;
  const sig = await m.account.signTypedData(openTypedData(FACTORY, 31337, m.address, salt, policy, nonce, deadline) as never);
  const body = JSON.stringify({ kind: "open", args: { owner: m.address, salt, deadline, policy }, sig }, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  const r = await fetch(`${RELAYER}/v1/relay`, { method: "POST", headers: { "content-type": "application/json", "cf-ipcountry": "DE" }, body });
  const j = (await r.json()) as { id?: string; state?: string; code?: string };
  if (!r.ok) throw new Error(`relayer refused the open: ${j.code}`);
  for (let i = 0; i < 60 && j.state !== "mined"; i++) {
    await new Promise((res) => setTimeout(res, 500));
    const s = (await (await fetch(`${RELAYER}/v1/relay/${j.id}`)).json()) as { state?: string; code?: string };
    if (s.state === "failed") throw new Error(`open failed: ${s.code}`);
    j.state = s.state;
  }
  if (j.state !== "mined") throw new Error("open not mined");
  return vaultAddress(FACTORY, IMPL, m.address, salt);
}

/** One real statement for account 1: sealed to its statement key, root posted on the fork's ReceiptBoard by the
 *  book's reporter (impersonated), bundle written for the local statements stand-in. */
export async function publishStatement(user: PrivateKeyAccount, vaultUsd: number): Promise<number> {
  await check();
  const root = await rootOf(user);
  const [, reporter, , lastEpoch] = (await pub.readContract({ address: BOARD, abi: BOARD_ABI, functionName: "books", args: [BOOK] })) as [Address, Address, Hex, bigint, bigint];
  const epoch = Number(lastEpoch) + 1;
  const statement = { epoch, account: "Account 1", navUsd: vaultUsd, pnlUsd: 0, positions: [], fills: [] };
  const e = buildEpoch(BOOK, epoch, [{ secret: receiptSecret(root, 0), recipientPublicKey: statementKeyPair(root, 0).publicKey, statement }], () => 0.5);
  await asSender(reporter, BOARD, encodeFunctionData({ abi: BOARD_ABI, functionName: "post", args: [BOOK, BigInt(epoch), e.root, e.dataHash, e.count] }));
  const day = new Date().toISOString().slice(0, 10);
  const bundle = { bookId: BOOK, epoch, day, root: e.root, dataHash: e.dataHash, count: e.count, items: e.items.map((i) => ({ tag: i.tag, sealed: i.sealed, payloadHash: i.payloadHash, proof: i.proof })) };
  mkdirSync(STATE, { recursive: true });
  writeFileSync(join(STATE, `bundle-${epoch}.json`), JSON.stringify(bundle));
  return epoch;
}

/** Account 1's vault funded and open, done off camera for clips recorded alone (--only): a USDC transfer from the test
 *  wallet, then the relayed open. A no-op when an earlier clip already did it. */
export async function ensureVault(user: PrivateKeyAccount, amount: bigint): Promise<Address> {
  const v = await predictedVault(user);
  if ((await pub.getCode({ address: v }))?.length) return v;
  const wc = createWalletClient({ account: user, chain: CHAIN, transport: http(RPC) });
  await pub.waitForTransactionReceipt({ hash: await wc.sendTransaction({ to: USDC, data: depositData(v, amount) }) });
  return openVaultViaRelayer(user);
}

export async function snapshot(): Promise<string> { return (await rpc("evm_snapshot", [])) as string; }
export async function revert(id: string) { await rpc("evm_revert", [id]); }
