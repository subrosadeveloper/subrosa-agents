// Copy rules from the spec. Every rendered string and the built dist/ is checked against BANNED.
export const BANNED: RegExp[] = [
  /anonymous/i,
  /invisible/i,
  /unhackable/i,
  /guarantee/i,
  /risk[- ]free/i,
  /\b\d+(\.\d+)?\s?% (APY|APR|returns?)/i,
  /\b(the )?first\b/i, // only with an approved exact claim; none is approved
];

// Extra checks for R9: the site carries no market numbers or performance talk.
export const MARKET_WORDS: RegExp[] = [
  /\bAPY\b/i, /\bAPR\b/i, /\breturns?\b/i, /\bprofit/i, /\bgains?\b/i, /\bP&L\b/i, /\bPnL\b/i,
  /\bvolume\b/i, /\bopen interest\b/i, /\bTVL\b/i, /\bwin rate\b/i, /\boutperform/i,
  /\$\s?\d/, /\b\d[\d,.]*\s?(USD|USDG)\s?(volume|TVL)/i,
];

export const NO_CHECK_NEEDED = true;
