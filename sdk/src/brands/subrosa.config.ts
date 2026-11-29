// SUBROSA AGENTS: your private agent. One agent per person, plain-language mandates, stock, index and
// commodity perps on Hyperliquid HIP-3, nobody can see it's you or copy what it does.
import type { BrandConfig } from "../brand";
import { CORE_ASSETS, HIP3_DEXES, type HlNetwork } from "./hl-listings";

// Backend §5.2: HyperCore markets by asset id (every live core perp on the fetch date), HIP-3 by deployer id.
const allowFor = (n: HlNetwork) => ({
  coreAssetIds: Object.values(CORE_ASSETS[n]).sort((a, b) => a - b),
  hip3Deployers: [...new Set(Object.values(HIP3_DEXES[n]).map((d) => d.deployer))],
});

export const subrosa: BrandConfig = {
  name: "Subrosa Agents",
  ticker: "", // left blank: no token exists yet (chain-facts.md); fill after an on-chain check
  audience: "retail",
  promise: "Your private agent for stock, index and commodity perps. Copy-proof by design, and your exit is always one signature away.",
  venues: [
    { id: "hl-tradexyz", phase: 1, role: "trade.xyz HIP-3 equity, index and commodity perps via approveAgent (trade-only, expiring)" },
    { id: "hl-kinetiq", phase: 1, role: "Markets by Kinetiq HIP-3 perps via approveAgent (trade-only, expiring)" },
    { id: "hl-core", phase: 1, role: "Hyperliquid core perps via approveAgent (trade-only, expiring)" },
    { id: "elysium-spot", phase: 2, role: "Elysium spot through the owner's AgentVault, once an on-chain price exists (D45)" },
  ],
  accounts: { mastersPerUser: [1, 3], subAccountsForSeparation: false },
  policy: {
    regimes: {
      rth: { maxLeverage: 5, sizeMult: 1, allowNewRisk: true },
      pre: { maxLeverage: 3, sizeMult: 0.5, allowNewRisk: true },
      post: { maxLeverage: 3, sizeMult: 0.5, allowNewRisk: true },
      overnight: { maxLeverage: 2, sizeMult: 0.25, allowNewRisk: true },
      weekend: { maxLeverage: 2, sizeMult: 0.25, allowNewRisk: true }, // internal-oracle session: hedges, not size
      holiday: { maxLeverage: 2, sizeMult: 0.25, allowNewRisk: false },
    },
    venues: ["hl-tradexyz", "hl-kinetiq", "hl-core"],
    markets: ["SPX", "NDX", "NVDA", "TSLA", "AAPL", "MSFT", "AMZN", "META", "GOOGL", "XAU", "XAG", "CL"],
    allow: { mainnet: allowFor("mainnet"), testnet: allowFor("testnet") },
    minOrderUsd: 10,
    maxOrderUsd: 2_500,
    maxGrossUsd: 25_000,
    maxMarketUsd: 10_000,
    dayCapUsd: 10_000,
    minLiqBufferPct: 0.25,
    drawdownKillPct: 0.2,
    maxOpenPositions: 6,
  },
  exec: { slices: [1, 4], sizeJitter: 0.3, gapSec: [20, 240], minChildUsd: 10,
    // Backend §6: weighted draw across the HyperCore and HIP-3 venues that list the market (hl-kinetiq joins once it
    // lists one); maxUsd is each venue's capacity per parent (the gross cap, so a child never splits below minChildUsd).
    venues: [{ id: "hl-tradexyz", weight: 0.6, maxUsd: 25_000 }, { id: "hl-core", weight: 0.4, maxUsd: 25_000 }, { id: "hl-kinetiq", weight: 0.2, maxUsd: 25_000 }] },
  receipts: { epochHours: 24, publicPerformanceDelayDays: 30, aggregateOnly: true },
  fees: { model: "subscription", builderCode: false, settle: "USDC on Elysium" },
  agentKeyDays: { hyperliquid: 30 },
  // Overview §7: the deploy configs (contracts/script/config/*.json "plans") carry the same rows
  plans: [
    { id: 1, name: "Solo", priceUsd6: 19_000_000, periodSecs: 30 * 86_400, maxAccounts: 1, customMandates: false },
    { id: 2, name: "Plus", priceUsd6: 49_000_000, periodSecs: 30 * 86_400, maxAccounts: 3, customMandates: true },
  ],
  templates: [
    { id: "weekend-hedge", title: "Weekend hedge", mandate: "When the stock market closes on Friday, hedge my stock perp exposure with an index perp, then take the hedge off at Monday's pre-market." },
    { id: "protect", title: "Protect my stocks", mandate: "If any of my stock perps falls more than X% from its high, open a short perp on that stock sized to cover half the position." },
    { id: "quiet-dip", title: "Quiet dip-buying", mandate: "Buy perps on my watchlist in small, irregular pieces when it dips, up to my weekly limit, never at the same time or size twice." },
  ],
};
