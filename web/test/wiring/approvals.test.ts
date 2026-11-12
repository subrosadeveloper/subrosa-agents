// R3
import { afterEach, describe, expect, it, vi } from "vitest";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { clear, derive, currentMasters } from "../../src/wiring/session";
import { approveHl, approveArcus, _resetSeenForTests } from "../../src/wiring/approvals";
import { mockFetch, setup } from "./helpers";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); _resetSeenForTests(); localStorage?.clear?.(); });
const NOW = 1_800_000_000_000, DAY = 86_400_000;

const hl = (agent: string, days: number) => ({ agentAddress: agent, typedData: { domain: { name: "HyperliquidSignTransaction", version: "1", chainId: 421614, verifyingContract: "0x0000000000000000000000000000000000000000" }, types: { "HyperliquidTransaction:ApproveAgent": [{ name: "hyperliquidChain", type: "string" }, { name: "agentAddress", type: "address" }, { name: "agentName", type: "string" }, { name: "nonce", type: "uint64" }] }, primaryType: "HyperliquidTransaction:ApproveAgent", message: { hyperliquidChain: "Mainnet", agentAddress: agent, agentName: ` valid_until ${NOW + days * DAY}`, nonce: String(NOW) } } });
const arcus = (idx: number, days: number) => ({ publicKeyHex: "00", typedData: { domain: { name: "Arcus API Key", version: "1", chainId: 4663 }, types: { CreateApiKey: [{ name: "apiWalletName", type: "string" }, { name: "apiWalletPublicKey", type: "string" }, { name: "validUntil", type: "uint256" }, { name: "nonce", type: "string" }, { name: "accountIndex", type: "uint8" }] }, primaryType: "CreateApiKey", message: { apiWalletName: "w", apiWalletPublicKey: "ab".repeat(32), validUntil: String(NOW + days * DAY), nonce: "1", accountIndex: idx } } });

async function ready() { setup(); await derive(); return currentMasters()[0]; }
const fresh = () => privateKeyToAccount(generatePrivateKey()).address;

describe("R3 approvals", () => {
  it("HL: approves a 30 day agent and posts the master signature", async () => {
    const m = await ready();
    const a = fresh();
    const net = mockFetch((s) => (s.url.endsWith("/agents") ? { json: hl(a, 30) } : { json: { ok: true } }));
    await approveHl(m, () => NOW);
    const active = net.seen.find((s) => s.url.endsWith("/agents/active"))!;
    expect(JSON.parse(active.body).signature).toMatch(/^0x[0-9a-f]{130}$/);
  });
  it("HL: refuses an expiry past 30 days and never posts it", async () => {
    const m = await ready();
    const net = mockFetch(() => ({ json: hl(fresh(), 60) }));
    await expect(approveHl(m, () => NOW)).rejects.toThrow(/30 days/);
    expect(net.seen.some((s) => s.url.endsWith("/agents/active"))).toBe(false);
  });
  it("HL: refuses an agent address it saw before (also after a reload)", async () => {
    const m = await ready();
    const a = fresh();
    mockFetch(() => ({ json: hl(a, 30) }));
    await approveHl(m, () => NOW);
    await expect(approveHl(m, () => NOW)).rejects.toThrow(/before/);
  });
  it("Arcus: only sub-accounts 0-9; 255 and 10 are refused before any request", async () => {
    const m = await ready();
    const net = mockFetch((s) => (s.url.endsWith("/agents") ? { json: arcus(JSON.parse(s.body).accountIndex, 30) } : { json: { ok: true } }));
    for (const bad of [255, 10, -1, 1.5]) await expect(approveArcus(m, bad, () => NOW)).rejects.toThrow(/0 to 9/);
    expect(net.seen.length).toBe(0);
    await approveArcus(m, 9, () => NOW);
    expect(net.seen.length).toBe(2);
  });
  it("Arcus: refuses an approval that names another sub-account", async () => {
    const m = await ready();
    mockFetch(() => ({ json: arcus(255, 30) }));
    await expect(approveArcus(m, 3, () => NOW)).rejects.toThrow(/different sub-account/);
  });
});
