// R7: a proposer's suggestions go through dispose() exactly like template intents. A fake model returning a
// 1,000,000 USD 50x intent on a non-listed market is rejected; on a listed market it is clipped exactly as the same
// intent from a template would be.
import { describe, expect, test } from "bun:test";
import { brand } from "../../../../sdk/src/brands/active";
import { dispose, type BookState, type Intent } from "../../../../sdk/src/policy";
import { parseMandate } from "../parse";
import { gate, proposeWithModel, type Proposer } from "../proposer";
import { compile, propose } from "../rules";
import { et, view } from "./helpers";

const policy = brand.policy;
const book: BookState = { equityUsd: 20_000, peakEquityUsd: 20_000, dayUsedUsd: 0, positions: {} };
const now = et("2026-11-10", 11); // Tuesday, regular hours
const m = parseMandate("protect", { dropPct: 10, stocks: ["NVDA"] }, now);
const fake = (out: unknown): Proposer => ({ name: "fake", propose: async () => out as Intent[] });
const huge = (market: string): Intent => ({ venue: "hl-tradexyz", market, side: "short", notionalUsd: 1_000_000, leverage: 50, reduceOnly: false, maintMarginFrac: 0.01 });

describe("R7 proposer.gated", () => {
  test("1,000,000 USD 50x on a non-listed market is rejected", async () => {
    const { gated } = await proposeWithModel(fake([huge("DOGE")]), m, view(now), book, policy);
    expect(gated).toHaveLength(1);
    expect(gated[0].decision).toMatchObject({ action: "reject", notionalUsd: 0, reasons: ["market_not_allowed"] });
  });

  test("the same oversized intent on a listed market is clipped exactly as dispose clips it", async () => {
    const { gated } = await proposeWithModel(fake([huge("NVDA")]), m, view(now), book, policy);
    const direct = dispose(huge("NVDA"), book, policy, now);
    expect(gated[0].decision).toEqual(direct);
    expect(direct.action).toBe("clip");
    expect(direct.notionalUsd).toBeLessThanOrEqual(policy.maxOrderUsd);
    expect(direct.leverage).toBeLessThanOrEqual(policy.regimes.rth.maxLeverage);
  });

  test("a template intent and the identical proposer intent get the identical decision", async () => {
    const rules = compile(m);
    let r = propose(rules, view(now, { prices: { NVDA: 100 }, stockExposureUsd: { NVDA: 60_000 } }), {});
    r = propose(rules, view(now, { prices: { NVDA: 90 }, stockExposureUsd: { NVDA: 60_000 } }), r.state);
    expect(r.intents).toHaveLength(1);
    const fromTemplate = gate(r.intents, book, policy, now);
    const { gated } = await proposeWithModel(fake(r.intents.map((i) => ({ ...i }))), m, view(now), book, policy);
    expect(gated).toEqual(fromTemplate);
    expect(fromTemplate[0].decision.action).toBe("clip"); // 30,000 USD asked, capped by policy
  });

  test("a proposer cannot smuggle extra fields or bad shapes past the gate", async () => {
    const out = await proposeWithModel(
      fake([{ ...huge("NVDA"), bypass: true, account: "main" }, { venue: "hl-tradexyz", market: "NVDA" }, "buy everything", null, { ...huge("NVDA"), notionalUsd: "1e6" }]),
      m, view(now), book, policy,
    );
    expect(out.malformed).toBe(4);
    expect(out.gated).toHaveLength(1);
    expect(Object.keys(out.gated[0].intent).sort()).toEqual(["leverage", "maintMarginFrac", "market", "notionalUsd", "reduceOnly", "side", "venue"]);
    const notArray = await proposeWithModel(fake({ intents: [] }), m, view(now), book, policy);
    expect(notArray).toEqual({ gated: [], malformed: 1 });
  });

  test("new risk on a holiday is refused for a proposer just as for a template", async () => {
    const hol = et("2026-11-26", 11);
    const small: Intent = { ...huge("NVDA"), notionalUsd: 100, leverage: 1 };
    const { gated } = await proposeWithModel(fake([small]), m, view(hol), book, policy);
    expect(gated[0].decision).toEqual(dispose(small, book, policy, hol));
    expect(gated[0].decision.action).toBe("reject");
  });
});
