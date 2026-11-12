// R2: valid_until = now + 30 days by default, refuses > 30 days and <= now; random sbr name.
import { describe, expect, test } from "bun:test";
import { buildApproval, MAX_AGENT_DAYS } from "../../../src/venues/hyperliquid";
import { freshSigner } from "./helpers";

const NOW = 1_762_800_000_000;
const DAY = 86_400_000;
const mk = (days?: number) => buildApproval(freshSigner().address, freshSigner().address, NOW, days, { used: new Set(), net: "testnet" });

describe("R2 expiry and name", () => {
  test("default is 30 days and the posted name carries valid_until in ms", () => {
    expect(MAX_AGENT_DAYS).toBe(30);
    const a = mk();
    expect(a.validUntilMs).toBe(NOW + 30 * DAY);
    expect((a.action as any).agentName).toBe(`${a.agentName} valid_until ${NOW + 30 * DAY}`);
    expect((a.action as any).hyperliquidChain).toBe("Testnet");
    expect((a.typedData as any).message.agentName).toBe((a.action as any).agentName);
  });
  test("2-day expiry for the testnet proof", () => expect(mk(2).validUntilMs).toBe(NOW + 2 * DAY));
  test("refuses more than 30 days and zero/negative/NaN", () => {
    expect(() => mk(30.0001)).toThrow(/beyond/);
    expect(() => mk(180)).toThrow(/beyond/);
    expect(() => mk(0)).toThrow(/after now/);
    expect(() => mk(-1)).toThrow(/after now/);
    expect(() => mk(Number.NaN)).toThrow();
  });
  test("name is sbr + 6 base32 chars, random, never derived from master or agent", () => {
    const names = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const m = freshSigner().address;
      const a = buildApproval(m, freshSigner().address, NOW, 30, { used: new Set() });
      expect(a.agentName).toMatch(/^sbr[a-z2-7]{6}$/);
      expect(m.toLowerCase()).not.toContain(a.agentName.slice(3));
      names.add(a.agentName);
    }
    expect(names.size).toBeGreaterThan(195);
  });
});
