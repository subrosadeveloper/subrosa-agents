// R8: relayer_runway_days = balance / (median gas cost of the last 50 mined txs x txs per day over 7 days); under 7
// days relayer_runway_low is 1 and one line goes to the ops alert hook.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { hype, median, runwayDays, runwayFrom, topUpWei, RUNWAY_TARGET_DAYS } from "../../src/relayer/runway";
import { deadline, deployStack, fund, newHotWallet, newOwner, policy, post, relayer, salt, settle, signOpen, startAnvil, type Chain, type HotWallet, type Stack } from "./helpers";

let ch: Chain, s: Stack, hw: HotWallet;
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); await fund(ch, hw.account.address); });
afterAll(() => { ch?.kill(); hw?.cleanup(); });

const metric = (text: string, name: string) => text.split("\n").find((l) => l.startsWith(name + " "))?.split(" ")[1];

test("R8 runwayDays: the formula, median of the last 50, and the edges", () => {
  expect(runwayDays(700n, [10n, 10n, 10n], 10)).toBe(7);
  expect(runwayDays(1000n, [1n, 100n, 3n], 1)).toBe(333.333);
  expect(median([5n, 1n, 9n, 3n])).toBe(4n);
  // only the last 50 costs count: 100 old expensive ones, then 50 cheap ones
  expect(runwayDays(5000n, [...Array(100).fill(1000n), ...Array(50).fill(10n)], 1)).toBe(500);
  expect(runwayDays(0n, [10n], 5)).toBe(0);
  expect(runwayDays(1n, [], 0)).toBe(Infinity);
  // fuzz: monotone in balance, never negative
  for (let i = 0; i < 300; i++) {
    const b = BigInt(Math.floor(Math.random() * 1e15)), c = BigInt(1 + Math.floor(Math.random() * 1e9)), tpd = 0.1 + Math.random() * 100;
    const d1 = runwayDays(b, [c], tpd), d2 = runwayDays(b * 2n, [c], tpd);
    expect(d1).toBeGreaterThanOrEqual(0); expect(d2).toBeGreaterThanOrEqual(d1);
  }
  const now = 10 * 86_400_000;
  const r = runwayFrom(70n, [{ ts: 0, costWei: 999n }, ...Array(7).fill(0).map((_, i) => ({ ts: now - i * 1000, costWei: 10n }))], now);
  expect(r.txPerDay).toBe(1); // the day-0 one is outside the 7-day window
  expect(r.days).toBe(7); expect(r.low).toBe(false);
});

test("R8 metrics from real mined relays; low runway sets the flag and alerts once", async () => {
  const alerts: string[] = [];
  const r = relayer(ch, s, { account: hw.account, alert: (t) => { alerts.push(t); } });
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) { const o = newOwner(); ids.push((await post(r, await signOpen(o, s, salt(`rw${i}`), policy(o.address), 0n, await deadline(ch)))).json.id); }
  await settle(r, ids);
  const costs: bigint[] = [];
  for (const id of ids) { const rc = await ch.pub.getTransactionReceipt({ hash: r.items.get(id)!.txHash! }); costs.push(BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice)); }
  let m = await r.metrics();
  const bal = BigInt(metric(m, "relayer_balance_wei")!);
  expect(Number(metric(m, "relayer_runway_days"))).toBeCloseTo(runwayDays(bal, costs, 3 / 7), 2);
  expect(metric(m, "relayer_runway_low")).toBe("0");
  expect(alerts.length).toBe(0);
  expect(Number(metric(m, "relayer_last_mined_ts"))).toBeGreaterThan(0);
  expect(m).toContain('relayer_queue_depth{lane="exit"} 0');
  expect(m).toContain('relayer_queue_depth{lane="open"} 0');
  // drop the balance to 2 x the median cost: 2 / (3/7) = 4.67 days < 7
  await fund(ch, hw.account.address, median(costs) * 2n);
  m = await r.metrics();
  expect(metric(m, "relayer_runway_low")).toBe("1");
  expect(Number(metric(m, "relayer_runway_days"))).toBeCloseTo(4.667, 2);
  await r.metrics(); await r.tick();
  expect(alerts.length).toBe(1); // one line per drop, not one per scrape
  expect(alerts[0]).toMatch(/runway low: 4\.66\d days/);
  expect(alerts[0]).toMatch(/ HYPE\); top up the hot wallet with about [0-9.]+ HYPE for 30 days/);
  expect(metric(m, "relayer_balance_hype")).toBe(hype(median(costs) * 2n));
  expect(alerts[0]).not.toMatch(/0x[0-9a-f]{40}/i); // no addresses in the ops line
});

test("HYPE runway: top-up to 30 days at the recent pace, and the HYPE figure", () => {
  const now = 10 * 86_400_000;
  const mined = Array.from({ length: 14 }, (_, i) => ({ ts: now - i * 12 * 3_600_000, costWei: 10n ** 15n })); // 2 a day at 0.001 HYPE
  // 30 days x 2 a day x 0.001 HYPE = 0.06 HYPE; holding 0.01 -> 0.05 to add
  expect(RUNWAY_TARGET_DAYS).toBe(30);
  expect(topUpWei(10n ** 16n, mined, now)).toBe(5n * 10n ** 16n);
  expect(topUpWei(10n ** 18n, mined, now)).toBe(0n);
  expect(topUpWei(0n, [], now)).toBe(0n);
  expect(hype(5n * 10n ** 16n)).toBe("0.05");
  expect(hype(1_234_567_890_123_456_789n)).toBe("1.2345");
  expect(hype(0n)).toBe("0");
  expect(hype(3n * 10n ** 18n)).toBe("3");
});
