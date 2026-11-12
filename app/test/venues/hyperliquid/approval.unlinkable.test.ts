// RC11 (r1-hl-04): agent names are public on Hyperliquid (extraAgents, explorer). No constant tag may appear across
// generated names, and validUntil is not an exact 30-day offset from the approval time (jitter across 25-30 days).
import { describe, expect, test } from "bun:test";
import { buildApproval } from "../../../src/venues/hyperliquid";
import { freshSigner } from "./helpers";

const NOW = 1_762_800_000_000;
const DAY = 86_400_000;
const mk = (days = 30) => buildApproval(freshSigner().address, freshSigner().address, NOW, days, { used: new Set(), net: "testnet" });

describe("RC11 agent names and validity do not tag Subrosa masters", () => {
  const all = Array.from({ length: 1000 }, () => mk());
  test("RC11 no substring (not even one character or a prefix) is shared by 1,000 generated names", () => {
    const names = all.map((a) => a.agentName);
    for (const ch of "abcdefghijklmnopqrstuvwxyz0123456789") expect(names.every((n) => n.includes(ch))).toBe(false);
    expect(new Set(names.map((n) => n.slice(0, 2))).size).toBeGreaterThan(300);
    expect(new Set(names.map((n) => n.length)).size).toBeGreaterThan(3);
    expect(names.filter((n) => n.startsWith("sbr")).length).toBeLessThan(5);
    expect(new Set(names).size).toBeGreaterThan(990);
  });
  test("RC11 validity is jittered within 25-30 days at a random millisecond, never exactly 30 days", () => {
    const offs = all.map((a) => a.validUntilMs - NOW);
    for (const d of offs) { expect(d).toBeGreaterThanOrEqual(25 * DAY); expect(d).toBeLessThanOrEqual(30 * DAY); }
    expect(offs.filter((d) => d === 30 * DAY).length).toBeLessThan(2);
    expect(Math.max(...offs) - Math.min(...offs)).toBeGreaterThan(4 * DAY);
    expect(new Set(offs.map((d) => d % 1000)).size).toBeGreaterThan(500);
    for (const a of all.slice(0, 50)) expect((a.action as any).agentName).toBe(`${a.agentName} valid_until ${a.validUntilMs}`);
  });
  test("RC11 a short testnet key stays within its requested days", () => {
    for (let i = 0; i < 200; i++) {
      const d = mk(2).validUntilMs - NOW;
      expect(d).toBeGreaterThan(0);
      expect(d).toBeLessThanOrEqual(2 * DAY);
    }
  });
});
