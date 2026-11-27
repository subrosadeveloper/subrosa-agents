// The enclave's approvals carry "<name> valid_until <unix ms>": a 5-12 char alphanumeric name (inside the venue's 16),
// a 13-digit millisecond expiry, Subrosa's 30 days at most, in both the action and the signed message.
import { expect, test } from "bun:test";
import { buildApproval, buildApprovalAt, MAX_AGENT_DAYS, NAME_MAX_LEN } from "../../../src/venues/hyperliquid/approval";
import { HL_AGENT_NAME_MAX } from "../../../../sdk/src/venues/hyperliquid";

const NOW = Date.UTC(2026, 10, 27, 12, 0);
const M = "0x2222222222222222222222222222222222222222" as const, A = "0x3333333333333333333333333333333333333333" as const;

test("approval agent name is '<name<=16> valid_until <ms>' within 30 days", () => {
  expect(NAME_MAX_LEN).toBeLessThanOrEqual(HL_AGENT_NAME_MAX);
  expect(MAX_AGENT_DAYS).toBe(30);
  const outs = [buildApproval(M, A, NOW), ...Array.from({ length: 50 }, (_, i) => buildApprovalAt(M, A, NOW, new Uint8Array(32).map((_, k) => (k * 37 + i * 11) & 255), i % 2 ? "mainnet" : "testnet"))];
  for (const o of outs) {
    const name = (o.action as { agentName: string }).agentName;
    const m = /^([A-Za-z0-9]{1,16}) valid_until (\d{13})$/.exec(name);
    expect(m).not.toBeNull();
    expect(m![1]).toBe(o.agentName);
    expect(Number(m![2])).toBe(o.validUntilMs);
    expect(o.validUntilMs).toBeGreaterThan(NOW);
    expect(o.validUntilMs).toBeLessThanOrEqual(NOW + 30 * 86_400_000);
    expect((o.typedData as { message: { agentName: string } }).message.agentName).toBe(name);
  }
});
