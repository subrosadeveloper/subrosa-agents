// approveAgent's expiry rides in the agent NAME as "<name> valid_until <unix ms>" (official SDKs): milliseconds, not
// seconds; the name part at most 16 chars; at most 180 days ahead.
import { describe, expect, test } from "bun:test";
import { HL_AGENT_NAME_MAX, approveAgent } from "../src/venues/hyperliquid";

const NOW = Date.UTC(2026, 10, 27, 12, 0);
const AGENT = "0x1111111111111111111111111111111111111111" as const;
const DAY = 86_400_000;

describe("approveAgent agent-name format", () => {
  test("exact format, milliseconds, name part kept as given", () => {
    const until = NOW + 30 * DAY;
    const { action, typedData } = approveAgent({ agentAddress: AGENT, agentName: "q7Rk2", validUntilMs: until, nonce: NOW }, NOW);
    const name = (action as unknown as { agentName: string }).agentName;
    expect(name).toBe(`q7Rk2 valid_until ${until}`);
    expect(name).toMatch(/^[A-Za-z0-9]{1,16} valid_until \d{13}$/);
    expect((typedData as unknown as { message: { agentName: string } }).message.agentName).toBe(name);
  });
  test("a seconds value, a fraction, an over-long name or a name with its own suffix is refused", () => {
    const sec = Math.floor((NOW + DAY) / 1000);
    expect(() => approveAgent({ agentAddress: AGENT, agentName: "a", validUntilMs: sec, nonce: NOW }, sec - 10)).toThrow(/milliseconds/);
    expect(() => approveAgent({ agentAddress: AGENT, agentName: "a", validUntilMs: NOW + DAY + 0.5, nonce: NOW }, NOW)).toThrow(/milliseconds/);
    expect(HL_AGENT_NAME_MAX).toBe(16);
    expect(() => approveAgent({ agentAddress: AGENT, agentName: "x".repeat(16), validUntilMs: NOW + DAY, nonce: NOW }, NOW)).not.toThrow();
    expect(() => approveAgent({ agentAddress: AGENT, agentName: "x".repeat(17), validUntilMs: NOW + DAY, nonce: NOW }, NOW)).toThrow(/16/);
    expect(() => approveAgent({ agentAddress: AGENT, agentName: "a valid_until 1", nonce: NOW }, NOW)).toThrow(/valid_until/);
  });
  test("at most 180 days ahead, never in the past", () => {
    expect(() => approveAgent({ agentAddress: AGENT, agentName: "a", validUntilMs: NOW + 180 * DAY, nonce: NOW }, NOW)).not.toThrow();
    expect(() => approveAgent({ agentAddress: AGENT, agentName: "a", validUntilMs: NOW + 180 * DAY + 1, nonce: NOW }, NOW)).toThrow(/180/);
    expect(() => approveAgent({ agentAddress: AGENT, agentName: "a", validUntilMs: NOW, nonce: NOW }, NOW)).toThrow(/past/);
  });
});
