// Factory calls the web app needs: nonce reads, vault discovery, calldata for self-submit. Addresses via contracts.ts only (R8).
import { createPublicClient, encodeFunctionData, formatUnits, http, parseAbi, parseAbiItem, type Address, type Hex, type PublicClient } from "viem";
import { rpcUrl } from "./env";
import { contractsFor, deployBlock } from "./contracts";

export const FACTORY_ABI = parseAbi([
  "function openBySig(address owner, bytes32 salt, (address agent, uint64 agentUntil, uint64 dayCapUsd6, uint64 maxTradeUsd6, uint16 maxSlippageBps) p, uint256 deadline, bytes sig) returns (address)",
  "function withdrawBySig(address vault, address token, address to, uint256 amount, uint256 deadline, bytes sig)",
  "function revokeBySig(address vault, uint256 deadline, bytes sig)",
  "function nonces(address) view returns (uint256)",
]);
const ERC20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function decimals() view returns (uint8)", "function symbol() view returns (string)"]);

let client: PublicClient | null = null;
export const publicClient = (): PublicClient => (client ??= createPublicClient({ transport: http(rpcUrl()) }));
export const _setClientForTests = (c: PublicClient | null) => { client = c; scanned.clear(); decimalsCache.clear(); };

export async function ownerNonce(chainId: number, owner: Address): Promise<bigint> {
  const { factory } = contractsFor(chainId);
  return (await publicClient().readContract({ address: factory, abi: FACTORY_ABI, functionName: "nonces", args: [owner] })) as bigint;
}

// Vault discovery pages eth_getLogs from the factory's deploy block (contracts.json) in bounded windows. Elysium makes
// about 6 to 7 blocks a second (elysium-facts 1.5) and public RPCs refuse wide address-filtered ranges, so one
// 0..latest query is never sent. A refused
// range halves the window; any other error backs off and retries. Progress is kept per owner, so the 30 s refresh and
// the exit scan only the blocks they have not seen.
const VAULT_OPENED = parseAbiItem("event VaultOpened(address indexed vault, address indexed owner, bytes32 salt)");
const CHUNK = 5_000_000n, MIN_CHUNK = 1_000n, TRIES = 5;
/** P-I-06: an empty answer for the newest blocks is not trusted for the session. A load-balanced RPC whose getLogs node
 *  lags its getBlockNumber node can answer [] for blocks it has not seen yet, so every lookup scans the last
 *  RESCAN_BLOCKS again (about 5 minutes at about 6.7 blocks a second). Duplicates are dropped. */
export const RESCAN_BLOCKS = 2_000n;
let backoffMs = 400;
const scanned = new Map<string, { next: bigint; vaults: Address[] }>();
export const _resetVaultScanForTests = (delayMs = 1) => { scanned.clear(); backoffMs = delayMs; };
const tooWide = (e: unknown) => /range|spans|too many|limit exceeded|narrow/i.test(String((e as Error)?.message ?? e));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function vaultsOf(chainId: number, owner: Address): Promise<Address[]> {
  const { factory } = contractsFor(chainId);
  const key = `${chainId}:${owner.toLowerCase()}`;
  const start = deployBlock(chainId, "AgentVaultFactory");
  const st = scanned.get(key) ?? { next: start, vaults: [] };
  const latest = await publicClient().getBlockNumber();
  let chunk = CHUNK, fails = 0;
  while (st.next <= latest) {
    const to = st.next + chunk - 1n < latest ? st.next + chunk - 1n : latest;
    let logs;
    try {
      logs = await publicClient().getLogs({ address: factory, event: VAULT_OPENED, args: { owner }, fromBlock: st.next, toBlock: to });
    } catch (e) {
      if (tooWide(e) && chunk > MIN_CHUNK) { chunk /= 2n; continue; }
      if (++fails >= TRIES) { scanned.set(key, st); throw e; }
      await sleep(backoffMs * 2 ** (fails - 1));
      continue;
    }
    fails = 0;
    for (const l of logs) { const v = l.args.vault as Address; if (!st.vaults.some((x) => x.toLowerCase() === v.toLowerCase())) st.vaults.push(v); }
    st.next = to + 1n;
  }
  const keep = latest + 1n - RESCAN_BLOCKS;
  if (st.next > keep) st.next = keep > start ? keep : start;
  scanned.set(key, st);
  return [...st.vaults];
}

const VAULT_READS = parseAbi([
  "function policy() view returns (address agent, uint64 agentUntil, uint64 dayCapUsd6, uint64 maxTradeUsd6, uint16 maxSlippageBps)",
  "function hlAccount() view returns (address)",
]);
/** The vault's agent and HyperCore account as the chain has them now. Throws when they cannot be read. */
export async function vaultAgent(vault: Address): Promise<{ agent: Address; hlAccount: Address }> {
  const c = publicClient();
  const [p, hl] = await Promise.all([
    c.readContract({ address: vault, abi: VAULT_READS, functionName: "policy" }),
    c.readContract({ address: vault, abi: VAULT_READS, functionName: "hlAccount" }),
  ]);
  return { agent: p[0], hlAccount: hl };
}

export async function tokenBalance(token: Address, vault: Address): Promise<bigint> {
  return (await publicClient().readContract({ address: token, abi: ERC20, functionName: "balanceOf", args: [vault] })) as bigint;
}

// todo 29 gap 4: each token's decimals come from its own decimals() on chain (USDC has 6, most others 18), read once per token.
const decimalsCache = new Map<string, number>();
export async function tokenDecimals(token: Address): Promise<number> {
  const k = token.toLowerCase();
  const hit = decimalsCache.get(k);
  if (hit !== undefined) return hit;
  const d = Number(await publicClient().readContract({ address: token, abi: ERC20, functionName: "decimals" }));
  if (!Number.isInteger(d) || d < 0 || d > 36) throw new Error(`token ${token} reports bad decimals`);
  decimalsCache.set(k, d);
  return d;
}

/** A vault's balances, each formatted with its own token's decimals. */
export async function vaultBalances(vault: Address, tokens: { symbol: string; address: Address }[]): Promise<{ token: string; amount: string }[]> {
  return Promise.all(tokens.map(async (t) => {
    const [raw, dec] = await Promise.all([tokenBalance(t.address, vault), tokenDecimals(t.address)]);
    return { token: t.symbol, amount: formatUnits(raw, dec) };
  }));
}

export function callData(kind: "withdraw" | "revoke" | "open", a: Record<string, any>, sig: Hex): Hex {
  if (kind === "withdraw") return encodeFunctionData({ abi: FACTORY_ABI, functionName: "withdrawBySig", args: [a.vault, a.token, a.to, a.amount, a.deadline, sig] });
  if (kind === "revoke") return encodeFunctionData({ abi: FACTORY_ABI, functionName: "revokeBySig", args: [a.vault, a.deadline, sig] });
  return encodeFunctionData({ abi: FACTORY_ABI, functionName: "openBySig", args: [a.owner, a.salt, a.policy, a.deadline, sig] });
}
