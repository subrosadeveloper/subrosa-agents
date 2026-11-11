// SUBROSA AGENTS: your private agent. One agent per person, plain-language mandates, tokenized stocks and
// RWA perps, nobody can see it's you or copy what it does.
import type { BrandConfig } from "../brand";

export const subrosa: BrandConfig = {
  name: "Subrosa Agents",
  ticker: "", // left blank: no token exists yet (chain-facts.md); fill after an on-chain check
  audience: "retail",
  promise: "Your private agent for tokenized stocks and RWA perps. Copy-proof by design, and your exit is always one signature away.",
  venues: [
    { id: "hl-tradexyz", phase: 1, role: "equity, index and commodity perps via approveAgent (trade-only, expiring)" },
    { id: "arcus", phase: 1, role: "Robinhood Chain RWA perps via a sub-account-scoped Ed25519 key" },
    { id: "rhc-spot", phase: 2, role: "Stock Token spot through the owner's AgentVault (on-chain caps, oracle slippage floor)" },
    { id: "lighter-rh", phase: 2, role: "Robinhood Chain perps via an API key that can only withdraw to the owner" },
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
    venues: ["hl-tradexyz", "arcus", "rhc-spot", "lighter-rh"],
    markets: ["SPX", "NDX", "NVDA", "TSLA", "AAPL", "MSFT", "AMZN", "META", "GOOGL", "XAU", "XAG", "CL"],
    minOrderUsd: 10,
    maxOrderUsd: 2_500,
    maxGrossUsd: 25_000,
    maxMarketUsd: 10_000,
    dayCapUsd: 10_000,
    minLiqBufferPct: 0.25,
    drawdownKillPct: 0.2,
    maxOpenPositions: 6,
  },
  exec: { slices: [1, 4], sizeJitter: 0.3, gapSec: [20, 240], venues: [{ id: "hl-tradexyz", weight: 0.6, maxUsd: 25_000 }, { id: "arcus", weight: 0.4, maxUsd: 25_000 }], minChildUsd: 10 },
  receipts: { epochHours: 24, publicPerformanceDelayDays: 30, aggregateOnly: true },
  fees: { model: "subscription", builderCode: false, settle: "USDG on Robinhood Chain" },
  agentKeyDays: { hyperliquid: 30, arcus: 30 },
  templates: [
    { id: "weekend-hedge", title: "Weekend hedge", mandate: "When the stock market closes on Friday, hedge my Stock Token exposure with an index perp, then take the hedge off at Monday's pre-market." },
    { id: "protect", title: "Protect my stocks", mandate: "If any of my stocks falls more than X% from its high, open a short perp on that stock sized to cover half the position." },
    { id: "quiet-dip", title: "Quiet dip-buying", mandate: "Buy my watchlist in small, irregular pieces when it dips, up to my weekly limit, never at the same time or size twice." },
  ],
};
