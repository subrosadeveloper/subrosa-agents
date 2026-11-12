// R2: valid_until within now + 25-30 days by default (RC11 jitter), refuses > 30 days and <= now; random name.
import { describe, expect, test } from "bun:test";
import { buildApproval, MAX_AGENT_DAYS } from "../../../src/venues/hyperliquid";
import { freshSigner } from "./helpers";

const NOW = 1_762_800_000_000;
const DAY = 86_400_000;
const mk = (days?: number) => buildApproval(freshSigner().address, freshSigner().address, NOW, days, { used: new Set(), net: "testnet" });

describe("R2 expiry and name", () => {
  test("default is at most 30 days and the posted name carries valid_until in ms", () => {
    expect(MAX_AGENT_DAYS).toBe(30);
    const a = mk();
    expect(a.validUntilMs).toBeLessThanOrEqual(NOW + 30 * DAY);
    expect(a.validUntilMs).toBeGreaterThanOrEqual(NOW + 25 * DAY);
    expect((a.action as any).agentName).toBe(`${a.agentName} valid_until ${a.validUntilMs}`);
    expect((a.action as any).hyperliquidChain).toBe("Testnet");
    expect((a.typedData as any).message.agentName).toBe((a.action as any).agentName);
  });
  test("2-day expiry for the testnet proof", () => expect(mk(2).validUntilMs).toBeLessThanOrEqual(NOW + 2 * DAY));
  test("refuses more than 30 days and zero/negative/NaN", () => {
    expect(() => mk(30.0001)).toThrow(/beyond/);
    expect(() => mk(180)).toThrow(/beyond/);
    expect(() => mk(0)).toThrow(/after now/);
    expect(() => mk(-1)).toThrow(/after now/);
    expect(() => mk(Number.NaN)).toThrow();
  });
  test("name is 5-12 random alphanumerics, never derived from master or agent", () => {
    const names = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const m = freshSigner().address;
      const a = buildApproval(m, freshSigner().address, NOW, 30, { used: new Set() });
      expect(a.agentName).toMatch(/^[a-z0-9]{5,12}$/);
      if (a.agentName.length >= 8) expect(m.toLowerCase()).not.toContain(a.agentName);
      names.add(a.agentName);
    }
    expect(names.size).toBeGreaterThan(195);
  });
});
