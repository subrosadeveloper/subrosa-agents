// Hyperliquid pieces of the exit that the sdk does not have yet, shared by the web exit and scripts/exit/signer.ts
// (so the website and the offline script sign the same bytes). No imports with side effects: bun loads this file
// from the script too.
//
// HIP-3 dexes keep their own margin. Subrosa's agent trades on the "xyz" dex (trade.xyz), so the user's USDC can sit
// there; withdraw3 pays out only from the main dex. The exit therefore moves xyz -> main with `sendAsset`, signed by
// the MASTER (the user's own key; an agent key cannot sign it), to the master itself, then withdraws.
// Checked live 2026-11-12: clearinghouseState takes `dex`, meta {dex:"xyz"} has collateralToken 0 (USDC), and spotMeta
// gives USDC token id 0x6d1e7cde53ba9467b783cb7c530ce054 (mainnet) / 0xeb62eee3685fc4c43992febcd9e75443 (testnet).
// Typed data follows hyperliquid-python-sdk `sign_send_asset_action` (SEND_ASSET_SIGN_TYPES).
import type { Address } from "viem";

/** The HIP-3 dexes the product uses, besides the main dex (""). */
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
  for (const d of [a.sourceDex, a.destinationDex]) if (d !== "" && !(HL_EXIT_DEXES as readonly string[]).includes(d)) throw new Error(`unknown dex ${d}`);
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
