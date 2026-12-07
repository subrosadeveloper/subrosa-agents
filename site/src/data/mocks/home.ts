/**
 * Home page copy — character-for-character from Figma
 * (WINXFW2nTM7zYwd5dGgm1T, frame 5628:5219 "Kelder — Home").
 * Placeholder data until a CMS exists.
 */

export interface NavLink {
  label: string;
  href: string;
}

export interface KeyValue {
  label: string;
  value: string;
}

export const header = {
  brand: "SUBROSA",
  // Plain text: the pages they named were removed.
  nav: [
    { label: "Overview", href: "#top" },
    { label: "Controls", href: "#controls" },
    { label: "Markets", href: "#instruments" },
    { label: "Getting started", href: "#getting-started" },
    { label: "Strategies", href: "#strategies" },
    { label: "Security", href: "#security" },
    { label: "Pricing", href: "#pricing" },
    { label: "Updates", href: "#updates" },
  ] satisfies NavLink[],
  login: { label: "Dashboard", href: "/dashboard" } satisfies NavLink,
  cta: { label: "Open dashboard", href: "/dashboard" } satisfies NavLink,
  menuLabel: "Menu",
};

export const hero = {
  label: "Private agents for public markets",
  title: "Your strategy. Your agent. Your business.",
  lead: "A private AI agent for Hyperliquid perps and HIP-3 RWA markets, native to Elysium. Set your mandate, choose your limits, and stay in control.",
  primary: { label: "Open dashboard", href: "/dashboard" } satisfies NavLink,
  secondary: { label: "See pricing", href: "#pricing" } satisfies NavLink,
};

export const dashboard = {
  balanceLabel: "Portfolio preview",
  balance: "$24,680",
  earned: "Your agent, working within your limits",
  /** 390 frame (5934:18667) shortens the month. */
  earnedShort: "Your agent, within your limits",
  rows: [
    { label: "Agent status", value: "Active" },
    { label: "Strategy", value: "Quiet dip-buying" },
    { label: "Risk policy", value: "Your limits" },
  ] satisfies KeyValue[],
  caption: "Your portfolio",
  ranges: ["3M", "YTD", "1Y"],
  activeRange: "YTD",
  rangesLabel: "Chart range",
  axis: ["$25k", "$20k", "$15k", "$10k"],
  months: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep"],
  tooltip: { date: "18 Jun", text: "Strategy updated" },
  allocation: [
    { label: "HIP-3 RWA perps", weight: 479.594, tone: "surface" },
    { label: "Hyperliquid perps", weight: 305.203, tone: "chart-300" },
    { label: "Elysium spot", weight: 87.203, tone: "chart-400" },
  ] as const,
};

export const controls = {
  label: "What you control",
  // "[d]" pins the 1440 line break (the browser fits one more word at 927px).
  title: "You set the rules.\u00a0[s]Your agent works [d]within them.",
  floor: {
    title: "Your limits, in code",
    text: "Set daily and per-trade limits, maximum leverage and a drawdown stop. The policy gate enforces the limits you choose.",
    marker: "Daily limit",
    // [light block, dark block] heights in px at the 1440 frame
    bars: [64, 112, 90, 154, 48, 102, 176],
  },
  sweep: {
    title: "Always on your terms",
    text: "Your mandate stays in effect",
    days: [
      { day: "M", date: "5", state: "done" },
      { day: "T", date: "6", state: "done" },
      { day: "W", date: "7", state: "done" },
      { day: "T", date: "8", state: "today" },
      { day: "F", date: "9", state: "next" },
      { day: "S", date: "10", state: "off" },
      { day: "S", date: "11", state: "off" },
    ] as const,
  },
  maturity: {
    title: "Risk policy",
    text: "Trade-only access",
    value: "30",
    unit: "days",
    note: "HyperCore agent approvals expire after 30 days and can be revoked at any time. HyperCore itself blocks withdraw and transfer calls from agent keys.",
  },
  recall: {
    value: "1",
    steps: [
      { time: "Your wallet", text: "Approve the agent" },
      { time: "At any time", text: "Revoke access" },
    ],
    title: "Revoke when you choose",
    text: "Your wallet approves scoped permissions per venue and can revoke access.",
  },
  approvers: {
    title: "Your wallet stays in control",
    text: "Your wallet approves the agent. Your strategy runs within the permissions you set.",
    roles: ["Your wallet", "Your agent"],
  },
};

export const instruments = {
  label: "Markets",
  title: "Markets that move beyond the closing bell.",
  // "[t]": the 1024 frame breaks this line by hand.
  lead: "Trade Hyperliquid perps, HIP-3 RWA markets and Elysium spot through an agent guided by the mandate and limits you choose.",
  items: [
    {
      name: "HIP-3 RWA perps",
      share: "RWA",
      note: "Stocks, indexes, commodities 24/7",
      gradient: "bills",
      rows: [
        { label: "Market", value: "trade.xyz & other HIP-3 deployers" },
        { label: "Access", value: "Trade-only agent on HyperCore" },
      ],
    },
    {
      name: "Hyperliquid perps",
      share: "Perps",
      note: "Native HyperCore orderbooks",
      gradient: "funds",
      rows: [
        { label: "Market", value: "~70 ms matching" },
        { label: "Access", value: "ElysiumCoreWriter" },
      ],
    },
    {
      name: "Elysium spot",
      share: "Spot",
      note: "Listed tokens via AgentVault",
      gradient: "overnight",
      rows: [
        { label: "Market", value: "Elysium AMMs & routers" },
        { label: "Access", value: "On-chain caps and oracle floor" },
      ],
    },
  ] as const,
};

export const gettingStarted = {
  label: "Getting started",
  title: "Your agent, in a few clear steps.",
  steps: [
    {
      number: "01",
      title: "Connect your wallet",
      text: "Your wallet derives fresh strategy accounts and keeps you in control.",
      duration: "01",
    },
    {
      number: "02",
      title: "Choose a mandate",
      text: "Start with a template or describe the rules for your agent in plain language.",
      duration: "02",
    },
    {
      number: "03",
      title: "Set your limits",
      text: "Choose your daily and per-trade limits, leverage and drawdown stop.",
      duration: "03",
    },
    {
      number: "04",
      title: "Approve your agent",
      text: "Approve scoped access. Your agent follows your mandate and policy.",
      duration: "04",
    },
  ],
};

export const situations = {
  label: "Your strategies",
  title: "One agent.\nA mandate that fits.",
  ladder: {
    caption: "Hedge your exposure",
    value: "Index perp",
    bars: [
      { month: "Jan", height: 110, tone: "accent" },
      { month: "Feb", height: 92.391, tone: "accent-strong" },
      { month: "Mar", height: 74.797, tone: "chart-400" },
      { month: "Apr", height: 57.188, tone: "chart-300" },
      { month: "May", height: 39.594, tone: "chart-200" },
      { month: "Jun", height: 22, tone: "chart-100" },
    ] as const,
    eyebrow: "Weekend hedge",
    title: "When the market closes, your hedge can begin",
    text: "Hedge your stock exposure over the weekend with a HIP-3 index perp, then take the hedge off in pre-market.",
  },
  seasonal: {
    caption: "Watchlist activity",
    value: "Your limits",
    bars: [
      { month: "J", height: 99, placed: true },
      { month: "F", height: 33, placed: false },
      { month: "M", height: 26.391, placed: false },
      { month: "A", height: 24.188, placed: false },
      { month: "M", height: 22, placed: false },
      { month: "J", height: 19.797, placed: false },
      { month: "J", height: 22, placed: false },
      { month: "A", height: 26.391, placed: false },
      { month: "S", height: 37.391, placed: false },
      { month: "O", height: 79.188, placed: true },
      { month: "N", height: 96.797, placed: true },
      { month: "D", height: 110, placed: true },
    ],
    eyebrow: "Quiet dip-buying",
    title: "Small orders, on your terms",
    text: "Buy your watchlist on dips in small, irregular pieces up to your chosen limit.",
  },
  reserve: {
    caption: "Protection policy",
    value: "Stock exposure",
    points: [
      { date: "2 Sep", label: "Price monitored", labelShort: "Monitored" },
      { date: "13 Nov", label: "Threshold" },
      { date: "20 Nov", label: "Hedge" },
    ],
    eyebrow: "Protect my stocks",
    title: "A clear rule for protecting your stocks",
    text: "When a stock falls by your chosen threshold, your agent can open a partial short hedge.",
  },
};

export const security = {
  label: "Security",
  title: "Your wallet. [p]Your control.",
  text: "HyperCore itself blocks withdraw and transfer from agent keys. Positions and fills on HyperCore remain public; identity privacy is not absolute.",
  cta: { label: "Explore your dashboard", href: "/dashboard" } satisfies NavLink,
};

export const pricing = {
  label: "Pricing",
  fee: "$19",
  text: "per month for Solo, paid in USDC on Elysium. [m]Plus is $49 per month. [m]No per-trade or P&L fees.",
  example: "Simple plans, paid monthly",
  split: { kept: 555.5, fee: 50.5 },
  kept: { value: "$19", label: "Solo / month" },
  feeLabel: { label: "Plus / month", value: "$49" },
  cta: { label: "Open dashboard", href: "/dashboard" } satisfies NavLink,
};

export const newsletter = {
  label: "Stay informed",
  title: "Your markets. Your private agent.",
  text: "Follow Subrosa on X and Telegram for updates, product news and information.",
  placeholder: "Email address",
  submit: "Get updates",
  note: "Updates from Subrosa.",
  envelope: "Private by design → yours to control",
};

export const footer = {
  tagline: "Private agents for public markets",
  social: [
    { label: "GitHub", href: "https://github.com/subrosadeveloper/subrosa-agents" },
    { label: "X", href: "https://x.com/Subrosaprotocol" },
    { label: "Telegram", href: "https://t.me/subrosaelysium" },
  ] satisfies NavLink[],
  columns: [
    {
      title: "Product",
      links: [
        { label: "Overview", href: "/" },
        { label: "How it works", href: "/#getting-started" },
        { label: "Markets", href: "/#instruments" },
      ],
    },
    {
      title: "Company",
      links: [
        { label: "Security", href: "/#security" },
        { label: "Dashboard", href: "/dashboard" },
        { label: "Community", href: "#footer" },
      ],
    },
    {
      title: "Legal",
      links: [
        { label: "Markets", href: "/#instruments" },
        { label: "Risk", href: "/#security" },
        { label: "Support", href: "/#footer" },
      ],
    },
  ] satisfies { title: string; links: NavLink[] }[],
  disclaimer:
    "Trading involves risk. Positions and fills are public; identity privacy is not absolute. Not offered in the US, Canada, UK, Switzerland, UAE, Singapore or sanctioned regions.",
  legal: "Subrosa Agents · Private by design",
  // "Footer / 768" splits the legal line into a badge and the copyright row.
  badge: "Your strategy. Your control.",
  legalCompact: "© 2026 Subrosa Agents",
  // "Footer / 390" splits it again: the entity line, then copyright + back to top.
  entity: "Subrosa Agents",
  copyright: "© 2026 Subrosa Agents",
  backToTop: "Back to top ↑",
  wordmark: "SUBROSA",
};
