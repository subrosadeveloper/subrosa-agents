// Read-only Hyperliquid view of a master for statements (public info endpoint). Its signer refuses to sign: no
// trading key here. A master can hold positions on the core (main) perp dex as well as on the HIP-3 dex the agent
// trades (xyz), and each dex has its own clearinghouse: the statement's NAV, positions and fills cover both.
import { HyperliquidAdapter } from "../venues/hyperliquid";
import type { StatementsConfig } from "./config";
import type { VenueReader } from "./content";
import type { Hex } from "./types";

const noSign = { address: `0x${"0".repeat(40)}` as Hex, signTypedData: async () => { throw new Error("read-only"); } };

export function hlReader(c: Pick<StatementsConfig, "STATEMENTS_NET" | "STATEMENTS_HL_DEX">, fetchImpl?: typeof fetch): VenueReader {
  // the HIP-3 dex first, then the core dex "" (once, when the configured dex is not already the core one)
  const dexes = c.STATEMENTS_HL_DEX === "" ? [""] : [c.STATEMENTS_HL_DEX, ""];
  return { venue: "hl-tradexyz", async read(masterId, start) {
    const reads = await Promise.all(dexes.map(async (dex) => {
      const a = new HyperliquidAdapter({ net: c.STATEMENTS_NET, dex, master: masterId as Hex, agent: noSign, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
      const [navUsd, pos, fills] = await Promise.all([a.equityUsd(), a.positions(), a.fills(start)]);
      // userFillsByTime returns every dex; on the core dex keep only core coins (a HIP-3 coin is "<dex>:<name>")
      return { navUsd, pos, fills: dex === "" ? fills.filter((f) => !f.market.includes(":")) : fills };
    }));
    return {
      navUsd: Math.round(reads.reduce((s, r) => s + r.navUsd, 0) * 1e6) / 1e6,
      positions: reads.flatMap((r) => r.pos.map((p) => ({ market: p.market, notionalUsd: p.sizeUsd }))),
      fills: reads.flatMap((r) => r.fills).sort((x, y) => x.atMs - y.atMs),
    };
  } };
}
