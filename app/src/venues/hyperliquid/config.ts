// Network config. Base URLs come only from here (R12). Market ids are never shared between networks: the adapter
// resolves asset ids from the live `perpDexs` + `meta` of the network it was built for.
export type HlNet = "mainnet" | "testnet";

const API: Readonly<Record<HlNet, string>> = Object.freeze({
  mainnet: "https://api.hyperliquid.xyz",
  testnet: "https://api.hyperliquid-testnet.xyz",
});

/** Deployers of the dexes we trade, per network, read from perpDexs on 2026-11-27 (docs/research/elysium-facts.md
 *  section 10). For checks and the record only: dexes are always selected by NAME, never by deployer. Testnet `xyz`
 *  is a stand-in with a different deployer (D26); testnet has no `mkts`. */
export const HL_DEX_DEPLOYER: Readonly<Record<HlNet, Readonly<Record<string, string>>>> = Object.freeze({
  mainnet: Object.freeze({ xyz: "0x88806a71d74ad0a510b350545c9ae490912f0888", mkts: "0x71f0019cc7fa79e4f42587fb7b9a817d8d2429ec" }),
  testnet: Object.freeze({ xyz: "0x7770132f86dd4002d018edd7d348f4a0e4340777" }),
});

export function hlConfig(net: HlNet, dex: string): { api: string; dex: string; source: "a" | "b" } {
  if (net !== "mainnet" && net !== "testnet") throw new Error(`unknown Hyperliquid network: ${String(net)}`);
  if (!/^[a-z0-9]{0,8}$/.test(dex)) throw new Error(`bad dex name: ${dex}`);
  return { api: API[net], dex, source: net === "mainnet" ? "a" : "b" };
}

/** HIP-3 asset id: 100000 + perpDexIndex * 10000 + indexInMeta (main dex "" is index 0 → plain indexInMeta).
 *  Python SDK: builder dexes start at 110000 for perpDexs()[1]. Verified against testnet perpDexs (xyz = 65). */
export function hlAssetId(perpDexIndex: number, indexInMeta: number): number {
  if (!Number.isInteger(perpDexIndex) || perpDexIndex < 0 || !Number.isInteger(indexInMeta) || indexInMeta < 0 || indexInMeta >= 10000) throw new Error("bad asset index");
  return perpDexIndex === 0 ? indexInMeta : 100000 + perpDexIndex * 10000 + indexInMeta;
}
