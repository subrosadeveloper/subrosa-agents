// Deposit routing (R8) per D22 and D29.
// D22: no on-chain USDG deposit on mainnet; USDG margin goes in through Arcus's own flow, signed by the user's fresh master.
// D29: ArcusGateway is NOT listed in the registry (crediting through it is unproven), so this adapter never routes to it:
// WETH and the Stock Tokens on Arcus's collateral list are also deposited by the master through Arcus's own documented
// on-chain deposit (guides/deposit-onchain). The route type keeps the gateway variant for when D29 is lifted.
export const ARCUS_COLLATERAL = ["WETH", "SPY", "QQQ", "TSLA", "AAPL", "NVDA", "META", "GOOGL", "AMZN", "MSFT"] as const; // GET /v1/spotAssets 2026-11-11
export const NOT_ARCUS_COLLATERAL = ["MSTR", "QCOM"] as const;

export const USDG_GUIDE =
  "Deposit USDG margin from your own fresh wallet in the Arcus app (Deposit). Your wallet signs it there; Subrosa never holds or moves it.";
export const TOKEN_GUIDE =
  "Deposit this token as collateral from your own fresh wallet using Arcus's on-chain deposit. Your wallet signs it; Subrosa never holds or moves it.";

export type DepositRoute =
  | { kind: "vault-gateway"; venue: "ArcusGateway" }
  | { kind: "arcus-app-flow"; guide: string; asset: string; signer: "user-master" };

export class NotArcusCollateralError extends Error {
  constructor(t: string) { super(`${t} is not Arcus collateral`); }
}

export function depositRoute(token: "USDG" | "WETH" | string): DepositRoute {
  const t = token.toUpperCase().replace(/^RH/, "").replace(/-USD(-SPOT)?$/, "");
  if (t === "USDG") return { kind: "arcus-app-flow", guide: USDG_GUIDE, asset: "USDG", signer: "user-master" };
  if ((ARCUS_COLLATERAL as readonly string[]).includes(t)) return { kind: "arcus-app-flow", guide: TOKEN_GUIDE, asset: t, signer: "user-master" };
  throw new NotArcusCollateralError(token);
}
