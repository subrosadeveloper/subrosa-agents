// R1: parsing is total and strict. Every bad input is refused with a ParseError naming the field.
import { describe, expect, test } from "bun:test";
import { ParseError, parseMandate, type TemplateId } from "../parse";

const WH = { hedgeRatio: 0.5, index: "SPX", venue: "hl-tradexyz" };
const PR = { dropPct: 10, coverRatio: 0.5, stocks: ["NVDA", "TSLA"] };
const QD = { watchlist: ["AAPL"], dipPct: 5, weeklyLimitUsd: 1000, venue: "hl-tradexyz" };
const T0 = 1_790_000_000_000;

type Case = [name: string, template: TemplateId, params: unknown, field: string];
const BAD: Case[] = [
  ["params null", "weekend-hedge", null, "params"],
  ["params array", "weekend-hedge", [WH], "params"],
  ["params string", "protect", "drop 10%", "params"],
  ["unknown field", "weekend-hedge", { ...WH, leverage: 5 }, "leverage"],
  ["unknown field proto-ish", "protect", { ...PR, master: "0xabc" }, "master"],
  ["hedgeRatio missing", "weekend-hedge", { index: "SPX", venue: "hl-tradexyz" }, "hedgeRatio"],
  ["hedgeRatio string", "weekend-hedge", { ...WH, hedgeRatio: "0.5" }, "hedgeRatio"],
  ["hedgeRatio low", "weekend-hedge", { ...WH, hedgeRatio: 0.2 }, "hedgeRatio"],
  ["hedgeRatio high", "weekend-hedge", { ...WH, hedgeRatio: 1.01 }, "hedgeRatio"],
  ["hedgeRatio NaN", "weekend-hedge", { ...WH, hedgeRatio: NaN }, "hedgeRatio"],
  ["hedgeRatio Infinity", "weekend-hedge", { ...WH, hedgeRatio: Infinity }, "hedgeRatio"],
  ["index unknown", "weekend-hedge", { ...WH, index: "DJI" }, "index"],
  ["index lowercase", "weekend-hedge", { ...WH, index: "spx" }, "index"],
  ["index missing", "weekend-hedge", { hedgeRatio: 0.5, venue: "hl-tradexyz" }, "index"],
  ["venue lighter", "weekend-hedge", { ...WH, venue: "lighter-rh" }, "venue"],
  ["venue number", "weekend-hedge", { ...WH, venue: 1 }, "venue"],
  ["dropPct low", "protect", { ...PR, dropPct: 2.99 }, "dropPct"],
  ["dropPct high", "protect", { ...PR, dropPct: 51 }, "dropPct"],
  ["dropPct string", "protect", { ...PR, dropPct: "10" }, "dropPct"],
  ["dropPct boolean", "protect", { ...PR, dropPct: true }, "dropPct"],
  ["coverRatio zero", "protect", { ...PR, coverRatio: 0 }, "coverRatio"],
  ["coverRatio above one", "protect", { ...PR, coverRatio: 1.5 }, "coverRatio"],
  ["coverRatio string", "protect", { ...PR, coverRatio: "0.5" }, "coverRatio"],
  ["stocks missing", "protect", { dropPct: 10 }, "stocks"],
  ["stocks empty", "protect", { ...PR, stocks: [] }, "stocks"],
  ["stocks not array", "protect", { ...PR, stocks: "NVDA" }, "stocks"],
  ["stocks too many", "protect", { ...PR, stocks: Array.from({ length: 11 }, (_, i) => "A".repeat(i % 6 + 1)) }, "stocks"],
  ["stocks number entry", "protect", { ...PR, stocks: ["NVDA", 7] }, "stocks[1]"],
  ["stocks duplicate", "protect", { ...PR, stocks: ["NVDA", "NVDA"] }, "stocks[1]"],
  ["stocks lowercase", "protect", { ...PR, stocks: ["nvda"] }, "stocks[0]"],
  ["stocks not allowed", "protect", { ...PR, stocks: ["NVDA", "GME"] }, "stocks[1]"],
  ["stocks index", "protect", { ...PR, stocks: ["SPX"] }, "stocks[0]"],
  ["stocks commodity", "protect", { ...PR, stocks: ["XAU"] }, "stocks[0]"],
  ["dipPct low", "quiet-dip", { ...QD, dipPct: 1 }, "dipPct"],
  ["dipPct high", "quiet-dip", { ...QD, dipPct: 31 }, "dipPct"],
  ["weeklyLimitUsd string", "quiet-dip", { ...QD, weeklyLimitUsd: "1000" }, "weeklyLimitUsd"],
  ["weeklyLimitUsd low", "quiet-dip", { ...QD, weeklyLimitUsd: 10 }, "weeklyLimitUsd"],
  ["weeklyLimitUsd high", "quiet-dip", { ...QD, weeklyLimitUsd: 1e9 }, "weeklyLimitUsd"],
  ["elysium-spot watchlist index", "quiet-dip", { ...QD, venue: "elysium-spot", watchlist: ["SPX"] }, "watchlist[0]"],
  ["watchlist not allowed", "quiet-dip", { ...QD, watchlist: ["AAPL", "DOGE"] }, "watchlist[1]"],
  ["watchlist missing", "quiet-dip", { dipPct: 5, weeklyLimitUsd: 1000, venue: "hl-tradexyz" }, "watchlist"],
];

describe("R1 parse.strict", () => {
  test("table holds at least 40 bad inputs", () => expect(BAD.length).toBeGreaterThanOrEqual(40));

  for (const [name, template, params, field] of BAD) {
    test(`rejects: ${name} (${field})`, () => {
      let err: unknown;
      try { parseMandate(template, params, T0); } catch (e) { err = e; }
      expect(err).toBeInstanceOf(ParseError);
      expect((err as ParseError).field).toBe(field);
      expect((err as ParseError).message.startsWith(field + ":")).toBe(true);
    });
  }

  test("unknown template and bad timestamp name their field", () => {
    expect(() => parseMandate("yolo" as TemplateId, WH, T0)).toThrow("template:");
    expect(() => parseMandate("weekend-hedge", WH, -1)).toThrow("createdMs:");
    expect(() => parseMandate("weekend-hedge", WH, 1.5)).toThrow("createdMs:");
  });

  test("good inputs parse, defaults fill, and lists are sorted for a stable hash", () => {
    const a = parseMandate("protect", { dropPct: 10, stocks: ["TSLA", "NVDA"] }, T0);
    const b = parseMandate("protect", { stocks: ["NVDA", "TSLA"], coverRatio: 0.5, dropPct: 10 }, T0);
    expect(a.params).toEqual({ dropPct: 10, coverRatio: 0.5, stocks: ["NVDA", "TSLA"] });
    expect(a.hash).toBe(b.hash);
    expect(a.hash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(parseMandate("protect", PR, T0 + 1).hash).not.toBe(a.hash);
    expect(parseMandate("weekend-hedge", WH, T0).template).toBe("weekend-hedge");
    expect(parseMandate("quiet-dip", QD, T0).params).toEqual(QD);
  });

  test("bounds are inclusive", () => {
    for (const r of [0.25, 1]) expect(() => parseMandate("weekend-hedge", { ...WH, hedgeRatio: r }, T0)).not.toThrow();
    for (const d of [3, 50]) expect(() => parseMandate("protect", { ...PR, dropPct: d }, T0)).not.toThrow();
    for (const d of [2, 30]) expect(() => parseMandate("quiet-dip", { ...QD, dipPct: d }, T0)).not.toThrow();
  });
});
