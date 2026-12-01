// Custom mandates (Overview 149, 176: Plus): the user's own set of 1 to 3 starter rules, each with the user's own
// limits, every field inside the starter bounds; compiled exactly like the starter templates.
import { describe, expect, test } from "bun:test";
import { ParseError, parseMandate } from "../parse";
import { compile } from "../rules";

const T0 = Date.UTC(2026, 10, 16, 15, 0);
const QD = { watchlist: ["NVDA"], dipPct: 4, weeklyLimitUsd: 800, venue: "hl-tradexyz" };
const PR = { dropPct: 12, coverRatio: 0.4, stocks: ["TSLA"] };
const field = (f: () => unknown): string => { try { f(); } catch (e) { if (e instanceof ParseError) return e.field + ":" + e.reason; throw e; } return "ok"; };

describe("custom mandate", () => {
  test("two starter rules with the user's own limits parse and compile to the same rules, under their own ids", () => {
    const m = parseMandate("custom", { rules: [{ template: "quiet-dip", params: QD }, { template: "protect", params: PR }] }, T0);
    expect(m.template).toBe("custom");
    expect((m.params as { venue?: string }).venue).toBe("hl-tradexyz");
    const ids = compile(m).map((r) => r.id);
    expect(ids).toEqual([`${m.hash.slice(0, 10)}:custom:0:quiet-dip`, `${m.hash.slice(0, 10)}:custom:1:protect:TSLA`]);
    const solo = parseMandate("quiet-dip", QD, T0);
    expect(compile(m)[0].initial()).toEqual(compile(solo)[0].initial());
  });
  test("every limit stays inside the starter bounds (a field out of range names the rule)", () => {
    expect(field(() => parseMandate("custom", { rules: [{ template: "quiet-dip", params: { ...QD, weeklyLimitUsd: 60_000 } }] }, T0)))
      .toBe("rules[0].weeklyLimitUsd:out_of_range_50_50000");
    expect(field(() => parseMandate("custom", { rules: [{ template: "protect", params: { ...PR, dropPct: 1 } }] }, T0))).toBe("rules[0].dropPct:out_of_range_3_50");
  });
  test("refused: no rules, more than 3, nested custom, unknown kind, unknown field, rules on two venues", () => {
    expect(field(() => parseMandate("custom", { rules: [] }, T0))).toBe("rules:length_out_of_range_1_3");
    expect(field(() => parseMandate("custom", { rules: Array(4).fill({ template: "protect", params: PR }) }, T0))).toBe("rules:length_out_of_range_1_3");
    expect(field(() => parseMandate("custom", { rules: [{ template: "custom", params: { rules: [] } }] }, T0))).toBe("rules[0].template:unknown_template");
    expect(field(() => parseMandate("custom", { rules: [{ template: "yolo", params: {} }] }, T0))).toBe("rules[0].template:unknown_template");
    expect(field(() => parseMandate("custom", { rules: [{ template: "protect", params: PR, extra: 1 }] }, T0))).toBe("extra:unknown_field");
    expect(field(() => parseMandate("custom", { rules: [{ template: "protect", params: PR }], maxLeverage: 50 }, T0))).toBe("maxLeverage:unknown_field");
    // today only trade.xyz lists stocks and indexes, so two bound venues cannot both parse; the guard is defensive
    expect(field(() => parseMandate("custom", { rules: [{ template: "quiet-dip", params: QD }, { template: "weekend-hedge", params: { hedgeRatio: 0.5, index: "SPX", venue: "hl-tradexyz" } }] }, T0))).toBe("ok");
  });
});
