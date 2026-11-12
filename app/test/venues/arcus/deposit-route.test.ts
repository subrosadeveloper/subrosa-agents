// R8 deposit routing per D22 + D29: USDG and the Arcus collateral tokens go in through Arcus's own flow, signed by the
// user's master; ArcusGateway is not listed (D29), so no route points to it. MSTR and QCOM are not Arcus collateral.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { depositRoute, NotArcusCollateralError } from "../../../src/venues/arcus";

describe("R8 deposit route", () => {
  test("USDG → arcus-app-flow, master-signed guide", () => {
    const r = depositRoute("USDG");
    expect(r.kind).toBe("arcus-app-flow");
    if (r.kind === "arcus-app-flow") { expect(r.signer).toBe("user-master"); expect(r.guide).toMatch(/your own fresh wallet/i); expect(r.guide).toMatch(/signs it/); }
  });
  test("WETH and the stock collateral → Arcus's own flow, never the gateway (D29)", () => {
    for (const t of ["WETH", "SPY", "QQQ", "TSLA", "AAPL", "NVDA", "META", "GOOGL", "AMZN", "MSFT", "TSLA-USD-SPOT", "weth"]) {
      const r = depositRoute(t);
      expect(r.kind).toBe("arcus-app-flow");
    }
  });
  test("MSTR, QCOM and unknown tokens throw", () => {
    for (const t of ["MSTR", "QCOM", "USDC", "BTC", ""]) expect(() => depositRoute(t)).toThrow(NotArcusCollateralError);
  });
  test("no adapter source depends on ArcusGateway", () => {
    const dir = new URL("../../../src/venues/arcus/", import.meta.url).pathname;
    for (const f of readdirSync(dir)) {
      const src = readFileSync(dir + f, "utf8").split("\n").filter((l) => !/^\s*\/\//.test(l) && !/kind: "vault-gateway"; venue: "ArcusGateway" }/.test(l)).join("\n");
      expect(src.includes("ArcusGateway")).toBe(false);
    }
  });
});
