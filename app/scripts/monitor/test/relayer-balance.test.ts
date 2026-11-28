// The relayer's HYPE balance, read from its own /metrics: one alert when it runs low or empty, one all-clear after.
import { expect, test } from "bun:test";
import { checkRelayer, emptyState } from "../events.ts";

const m = (hype: number, low: 0 | 1, days = 10) =>
  `relayer_balance_wei 1\nrelayer_balance_hype ${hype}\nrelayer_topup_hype 0.5\nrelayer_runway_days ${days}\nrelayer_runway_low ${low}\n`;

test("relayer HYPE balance: one ACT when low, nothing while it stays low, one all-clear when topped up", () => {
  const st = emptyState(99901, 0);
  const t = 1_800_000_000;
  expect(checkRelayer(st, m(1, 0), t)).toEqual([]);
  const a = checkRelayer(st, m(0.02, 1, 2), t + 60);
  expect(a.length).toBe(1);
  expect(a[0].severity).toBe("ACT");
  expect(a[0].text).toContain("Relayer HYPE balance low: 0.02 HYPE, about 2.0 days");
  expect(a[0].text).toContain("about 0.5 HYPE gives 30 days");
  expect(checkRelayer(st, m(0.01, 1, 1), t + 120)).toEqual([]);
  const c = checkRelayer(st, m(2, 0, 40), t + 180);
  expect(c.length).toBe(1);
  expect(c[0].severity).toBe("NOTE");
  expect(c[0].text).toContain("recovered");
});

test("relayer HYPE balance: an empty wallet alerts even when the runway gauge is missing", () => {
  const st = emptyState(99901, 0);
  const a = checkRelayer(st, "relayer_balance_hype 0\n", 1_800_000_000);
  expect(a.length).toBe(1);
  expect(a[0].text).toContain("0 HYPE");
});

test("relayer HYPE balance: no gauge, no alert; the allowance ceiling line still works beside it", () => {
  const st = emptyState(99901, 0);
  expect(checkRelayer(st, "garbage", 1_800_000_000)).toEqual([]);
  const both = `relayer_balance_hype 0\nrelayer_allowance_gas_used{window="day"} 30\nrelayer_allowance_gas_ceiling 30\n`;
  expect(checkRelayer(st, both, 1_800_000_000).map((x) => x.key.split("@")[0].split(":")[0])).toEqual(["relayer-gas-low", "relayer-ceiling"]);
});
