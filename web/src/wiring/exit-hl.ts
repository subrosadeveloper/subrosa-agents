// Hyperliquid pieces of the exit that the sdk does not have yet, shared by the web exit and app/scripts/exit/signer.ts
// (so the website and the offline script sign the same bytes). No imports with side effects: bun loads this file
// from the script too.
//
// HIP-3 dexes keep their own margin. Subrosa's agent trades on the "xyz" dex (trade.xyz), so the user's USDC can sit
// there; withdraw3 pays out only from the main dex. The exit therefore moves xyz -> main with `sendAsset`, signed by
// the MASTER (the user's own key; an agent key cannot sign it), to the master itself, then withdraws.
// Checked live 2026-11-12: clearinghouseState takes `dex`, meta {dex:"xyz"} has collateralToken 0 (USDC), and spotMeta
// gives USDC token id 0x6d1e7cde53ba9467b783cb7c530ce054 (mainnet) / 0xeb62eee3685fc4c43992febcd9e75443 (testnet).
// Typed data follows hyperliquid-python-sdk `sign_send_asset_action` (SEND_ASSET_SIGN_TYPES) and
// `sign_usd_class_transfer_action` (USD_CLASS_TRANSFER_SIGN_TYPES).
//
// P-I-01 (port review r1): USDC that reaches HyperCore from HyperEVM lands in SPOT, and a leaked agent key could move
// margin to spot or to any other dex. So the exit reads spotClearinghouseState and moves spot USDC to perp with a
// master-signed usdClassTransfer (toPerp only, same account), and reads every dex `perpDexs` lists, not a fixed set.
// Checked live 2026-11-27: perpDexs mainnet = [null, xyz, flx, vntl, hyna, km, abcd, cash, para, mkts, io]; testnet
// lists 288 dexes, some with capitals or "<3" in the name. meta {dex} collateralToken: xyz/abcd/para/mkts/io = 0
// (USDC); flx/vntl/km = 360, hyna = 235, cash = 268 (not USDC: such a dex is reported, never moved as USDC).
import type { Address } from "viem";

/** The HIP-3 dexes the product uses, besides the main dex (""): always read, even when perpDexs cannot be. */
export const HL_EXIT_DEXES = ["xyz", "mkts"] as const;
/** The names users know them by. */
export const HL_DEX_NAME: Record<(typeof HL_EXIT_DEXES)[number], string> = { xyz: "trade.xyz", mkts: "Markets by Kinetiq" };
export const HL_USDC_TOKEN = { mainnet: "USDC:0x6d1e7cde53ba9467b783cb7c530ce054", testnet: "USDC:0xeb62eee3685fc4c43992febcd9e75443" } as const;
const SIG_CHAIN = "0x66eee";
const ZERO = "0x0000000000000000000000000000000000000000" as Address;

/** sendAsset of USDC between two perp dexes of ONE account: `master` is both the signer and the destination. */
export function sendAssetTypedData(a: { master: Address; sourceDex: string; destinationDex: string; amountUsd: string; time: number; mainnet: boolean }) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(a.master)) throw new Error("master must be an address");
  if (!/^\d+(\.\d+)?$/.test(a.amountUsd)) throw new Error("amountUsd must be a plain decimal string");
  if (!Number.isSafeInteger(a.time) || a.time <= 0) throw new Error("time must be a ms timestamp");
  if (a.sourceDex === a.destinationDex) throw new Error("source and destination dex are the same");
  for (const d of [a.sourceDex, a.destinationDex]) if (d !== "" && !isDexName(d)) throw new Error(`unknown dex ${d}`);
  const hyperliquidChain = a.mainnet ? "Mainnet" : "Testnet";
  const token = a.mainnet ? HL_USDC_TOKEN.mainnet : HL_USDC_TOKEN.testnet;
  // the destination is the master itself, always: this only moves margin between the account's own dexes
  const destination = a.master;
  const action = { type: "sendAsset", signatureChainId: SIG_CHAIN, hyperliquidChain, destination, sourceDex: a.sourceDex,
    destinationDex: a.destinationDex, token, amount: a.amountUsd, fromSubAccount: "", nonce: a.time };
  const typedData = {
    domain: { name: "HyperliquidSignTransaction", version: "1", chainId: Number(SIG_CHAIN), verifyingContract: ZERO },
    types: { "HyperliquidTransaction:SendAsset": [
      { name: "hyperliquidChain", type: "string" }, { name: "destination", type: "string" },
      { name: "sourceDex", type: "string" }, { name: "destinationDex", type: "string" },
      { name: "token", type: "string" }, { name: "amount", type: "string" },
      { name: "fromSubAccount", type: "string" }, { name: "nonce", type: "uint64" }] },
    primaryType: "HyperliquidTransaction:SendAsset" as const,
    message: { hyperliquidChain, destination, sourceDex: a.sourceDex, destinationDex: a.destinationDex, token, amount: a.amountUsd,
      fromSubAccount: "", nonce: BigInt(a.time) },
  };
  return { action, typedData };
}

/** A dex name as perpDexs gives it: 1-16 printable ASCII characters, no space, quote or backslash. */
export function isDexName(d: unknown): d is string {
  return typeof d === "string" && /^[\x21-\x7e]{1,16}$/.test(d) && !/["\\]/.test(d);
}

/** Parses a perpDexs answer ([null, {name}, ...]; null = the main dex) into the HIP-3 dex names. Throws when it cannot
 *  be read. A name that is not a plain dex name throws too: an unreadable list is unknown, never "no other dexes". */
export function parsePerpDexs(j: unknown): string[] {
  if (!Array.isArray(j)) throw new Error("the venue answer could not be read");
  const out: string[] = [];
  for (const e of j) {
    if (e === null) continue;
    const n = (e as { name?: unknown } | undefined)?.name;
    if (!isDexName(n)) throw new Error("the venue answer could not be read");
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

/** Every dex the exit reads: the product's own dexes first, then the rest of perpDexs. */
export function exitDexes(listed: readonly string[] | null): string[] {
  const out: string[] = [...HL_EXIT_DEXES];
  for (const d of listed ?? []) if (!out.includes(d)) out.push(d);
  return out;
}

export interface SpotBalance { coin: string; token: number; total: string; hold: string }
/** Parses a spotClearinghouseState answer. A missing or malformed field throws: unreadable spot is unknown. */
export function parseSpot(j: unknown): SpotBalance[] {
  const b = (j as { balances?: unknown } | null)?.balances;
  if (!Array.isArray(b)) throw new Error("the venue answer could not be read");
  return b.map((x) => {
    const o = x as { coin?: unknown; token?: unknown; total?: unknown; hold?: unknown } | null;
    if (typeof o?.coin !== "string" || typeof o.token !== "number" || usdUnits(o.total) === null || usdUnits(o.hold) === null) throw new Error("the venue answer could not be read");
    return { coin: o.coin, token: o.token, total: o.total as string, hold: o.hold as string };
  });
}
/** HyperCore spot USDC is token 0 on mainnet and testnet (spotMeta, checked 2026-11-12). */
export const HL_SPOT_USDC_TOKEN = 0;

/** usdClassTransfer of USDC from the account's own spot balance to its own perp (main dex) balance. Signed by the
 *  master. There is no destination (it never leaves the account) and toPerp is always true. */
export function usdClassTransferTypedData(a: { amountUsd: string; time: number; mainnet: boolean }) {
  if (!/^\d+(\.\d+)?$/.test(a.amountUsd)) throw new Error("amountUsd must be a plain decimal string");
  if (!Number.isSafeInteger(a.time) || a.time <= 0) throw new Error("time must be a ms timestamp");
  const hyperliquidChain = a.mainnet ? "Mainnet" : "Testnet";
  const action = { type: "usdClassTransfer", signatureChainId: SIG_CHAIN, hyperliquidChain, amount: a.amountUsd, toPerp: true, nonce: a.time };
  const typedData = {
    domain: { name: "HyperliquidSignTransaction", version: "1", chainId: Number(SIG_CHAIN), verifyingContract: ZERO },
    types: { "HyperliquidTransaction:UsdClassTransfer": [
      { name: "hyperliquidChain", type: "string" }, { name: "amount", type: "string" },
      { name: "toPerp", type: "bool" }, { name: "nonce", type: "uint64" }] },
    primaryType: "HyperliquidTransaction:UsdClassTransfer" as const,
    message: { hyperliquidChain, amount: a.amountUsd, toPerp: true, nonce: BigInt(a.time) },
  };
  return { action, typedData };
}

/** "12.5" -> 12_500_000n (6 decimals; extra digits dropped). Anything else -> null (unknown, never zero). */
export function usdUnits(v: unknown): bigint | null {
  if (typeof v !== "string" || !/^\d+(\.\d+)?$/.test(v)) return null;
  const [i, f = ""] = v.split(".");
  return BigInt(i + (f + "000000").slice(0, 6));
}

export interface HlDexState { withdrawable: string; accountValue: string }

/** Parses a clearinghouseState answer. A missing or malformed field throws: an unreadable dex is unknown, not empty. */
export function parseHlState(j: unknown): HlDexState {
  const o = j as { withdrawable?: unknown; marginSummary?: { accountValue?: unknown } } | null;
  const w = o?.withdrawable, av = o?.marginSummary?.accountValue;
  if (usdUnits(w) === null || usdUnits(av) === null) throw new Error("the venue answer could not be read");
  return { withdrawable: w as string, accountValue: av as string };
}

// Spec B§3: `revoke()` "also triggers an off-chain revoke of the HyperCore `approveAgent` approval". Hyperliquid has
// no separate revoke action. Its docs (Nonces and API wallets, "API wallet pruning", read 2026-11-30): a named agent
// "is deregistered ... when an ApproveAgent action is sent with a matching name". So the exit reads the account's
// named agents (info `extraAgents`, fields name / address / validUntil per hyperliquid-python-sdk Info.extra_agents)
// and, signed by the master, approves a throwaway address under each name. The throwaway is 20 random bytes: no key
// exists for it, so nothing can ever sign as it.
export interface HlAgent { name: string; address: Address; validUntil: number | null }

/** The answer to info {type:"extraAgents"}. Throws on anything that is not a list of named agents. */
export function parseExtraAgents(j: unknown): HlAgent[] {
  if (!Array.isArray(j)) throw new Error("venue unreachable");
  return j.map((a) => {
    const o = a as { name?: unknown; address?: unknown; validUntil?: unknown };
    if (typeof o?.name !== "string" || typeof o.address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(o.address)) throw new Error("venue unreachable");
    return { name: agentBaseName(o.name), address: o.address as Address, validUntil: typeof o.validUntil === "number" && Number.isFinite(o.validUntil) ? o.validUntil : null };
  });
}

/** The name part of an agent name, without a " valid_until <ms>" suffix. */
export const agentBaseName = (n: string): string => n.replace(/\s*valid_until\s+\d+\s*$/, "").trim();

/** 20 random bytes as an address: an approval target nobody holds a key for. */
export function throwawayAddress(rand: (b: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)): Address {
  const b = rand(new Uint8Array(20));
  return `0x${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}` as Address;
}
