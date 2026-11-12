// FS-1 regression (from the audit PoC feeds-statements-supply/venue-price-mismatch): a rule bound to Arcus is priced
// from Arcus's own quote, and the new-risk gate refuses any price that is not its fresh quote for the order venue.
import { expect, test } from "bun:test";
import { compile, propose } from "../../src/mandate/rules";
import { parseMandate } from "../../src/mandate/parse";
import { QuoteBook } from "../../src/prices/book";
import { priceFeeds } from "../../src/prices/feed";
import { MarketState } from "../../src/prices/market";
import { daily } from "./market-fakes";
import { addMaster, makeEnv, venueOf } from "../enclave/helpers";

const NOW = Date.UTC(2026, 10, 19, 15, 0); // Thursday 10:00 ET, market open
const MASTER = "0x00000000000000000000000000000000000000b1";
const E18 = (10n ** 18n).toString();

function setup(hlAgeMs: number, hlPx: number, net: "mainnet" | "testnet" = "mainnet") {
  const book = new QuoteBook();
  const tHl = NOW - hlAgeMs;
  expect(book.ingest({ symbol: "NVDA", px: hlPx, tsMs: tHl, source: "hl", instrument: "NVDA", open: true }, tHl).accepted).toBe(true);
  expect(book.ingest({ symbol: "NVDA", px: 200, tsMs: NOW, source: "arcus", instrument: "NVDA", open: true }, NOW).accepted).toBe(true);
  const state = new MarketState();
  state.apply({ k: "candles", symbol: "NVDA", candles: daily(NOW, [150, 180, 200, 190, 185]) }, NOW - 60_000);
  state.apply({ k: "mult", symbol: "NVDA", ui: E18, next: E18, effectiveAtMs: 0 }, NOW - 60_000);
  return priceFeeds(book, net, ["NVDA"], undefined, { state });
}
const view = (snap: any, prices: Record<string, number>) => ({ nowMs: NOW, prices, highs20d: snap.highs20d, stockExposureUsd: snap.stockExposureUsd ?? {},
  positions: {}, weekSpentUsd: 0, multipliers: snap.multipliers, strict: true }) as never;
const dip = (venue: "arcus" | "hl-tradexyz") => compile(parseMandate("quiet-dip", { watchlist: ["NVDA"], dipPct: 5, weeklyLimitUsd: 5000, venue }, NOW, "mainnet"));

test("FS-1: a 2-hour-old HL dip quote no longer opens a long on Arcus (Arcus fresh at the 20-day high)", async () => {
  const snap = await setup(2 * 3_600_000, 180).snapshot(MASTER, NOW);
  expect(snap.pricesByVenue?.arcus?.NVDA).toBe(200);             // the Arcus rule is priced from Arcus
  expect(propose(dip("arcus"), view(snap, snap.pricesByVenue!.arcus!), {}).intents).toEqual([]);
  // the gate refuses the stale HL price even if a rule decided on it, and accepts Arcus's own fresh quote
  expect(snap.refuseNewRisk!("arcus", "NVDA", 180)).toBe("price_not_venue_quote NVDA arcus");
  expect(snap.refuseNewRisk!("arcus", "NVDA", 200)).toBeNull();
  expect(snap.refuseNewRisk!("hl-tradexyz", "NVDA", 180)).toBe("no_venue_quote NVDA hl-tradexyz");
});

test("FS-1 control: with a fresh HL quote equal to Arcus (200) each venue prices 200 and nothing is bought", async () => {
  const snap = await setup(5_000, 200).snapshot(MASTER, NOW);
  expect(snap.prices.NVDA).toBe(200);
  expect(snap.pricesByVenue?.["hl-tradexyz"]?.NVDA).toBe(200);
  expect(propose(dip("arcus"), view(snap, snap.pricesByVenue!.arcus!), {}).intents).toEqual([]);
  expect(snap.refuseNewRisk!("hl-tradexyz", "NVDA", 200)).toBeNull();
});

test("FS-1 control: a fresh HL dip still decides on hl-tradexyz; the price check never hides the spread refusal", async () => {
  const snap = await setup(5_000, 180).snapshot(MASTER, NOW);
  const prices = snap.pricesByVenue!["hl-tradexyz"]!;
  const out = propose(dip("hl-tradexyz"), view(snap, prices), {});
  expect(out.intents).toMatchObject([{ venue: "hl-tradexyz", market: "NVDA", side: "long", reduceOnly: false }]);
  expect(snap.refuseNewRisk!("hl-tradexyz", "NVDA", prices.NVDA)).toMatch(/^spread NVDA /); // HL 180 vs Arcus 200
});

test("FS-1 runner: the runner prices an Arcus-bound mandate from Arcus and passes the price it used to the gate", async () => {
  const env = await makeEnv();
  const m = await addMaster(env, NOW - 1000, "quiet-dip", { watchlist: ["NVDA"], dipPct: 5, weeklyLimitUsd: 5000, venue: "arcus" }, "arcus");
  const used: Array<[string, string, number | undefined]> = [];
  // the default (HL) price shows a dip, the Arcus price does not
  env.feeds.snap = { prices: { NVDA: 180 }, pricesByVenue: { arcus: { NVDA: 200 } }, highs20d: { NVDA: 200 }, stockExposureUsd: {},
    refuseNewRisk: (v, s, px) => { used.push([v, s, px]); return null; } };
  await env.runner.tick(NOW);
  expect(used).toEqual([]);
  expect(venueOf(env, m, "arcus").placed.length).toBe(0);
  // Arcus itself dips: the order goes ahead and the gate sees Arcus's price
  env.feeds.snap = { ...env.feeds.snap, pricesByVenue: { arcus: { NVDA: 180 } } };
  await env.runner.tick(NOW + 60_000);
  expect(used).toEqual([["arcus", "NVDA", 180]]);
});
