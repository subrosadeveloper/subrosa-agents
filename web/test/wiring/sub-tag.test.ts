// D79 + GATE2-M1: while unlocked, the agents and mandate requests carry the subscription SECRET (never the activation,
// never a wallet address, never the public tag); the enclave computes the tag from it and reads the plan paid on chain
// for that tag. The router is paid with tag = keccak256(secret).
import { afterEach, describe, expect, it, vi } from "vitest";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { keccak256 } from "viem";
import { clear, derive, currentMasters, subscriptionSecretFor, subscriptionTag } from "../../src/wiring/session";
import { approveHl, setMandate, _resetSeenForTests } from "../../src/wiring/approvals";
import { mockFetch, setup } from "./helpers";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); _resetSeenForTests(); });
const NOW = 1_800_000_000_000, DAY = 86_400_000;
const hl = (agent: string) => ({ agentAddress: agent, ticket: "dGs.c2ln", typedData: { domain: { name: "HyperliquidSignTransaction", version: "1", chainId: 421614, verifyingContract: "0x0000000000000000000000000000000000000000" }, types: { "HyperliquidTransaction:ApproveAgent": [{ name: "hyperliquidChain", type: "string" }, { name: "agentAddress", type: "address" }, { name: "agentName", type: "string" }, { name: "nonce", type: "uint64" }] }, primaryType: "HyperliquidTransaction:ApproveAgent", message: { hyperliquidChain: "Mainnet", agentAddress: agent, agentName: ` valid_until ${NOW + 30 * DAY}`, nonce: String(NOW) } } });

describe("subscription secret in enclave requests (D79, GATE2-M1)", () => {
  it("agents and mandate send the unlocked subscription secret, never the tag; the activation sends neither", async () => {
    setup(); await derive();
    const m = currentMasters()[0], tag = subscriptionTag(), secret = subscriptionSecretFor();
    const net = mockFetch((s) => (s.url.endsWith("/agents") ? { json: hl(privateKeyToAccount(generatePrivateKey()).address) } : s.url.endsWith("/mandate") ? { json: { mandateHash: `0x${"ab".repeat(32)}` } } : { json: { ok: true } }));
    await approveHl(m, () => NOW);
    await setMandate(m, "quiet-dip", {});
    const body = (end: string) => JSON.parse(net.seen.find((s) => s.url.endsWith(end))!.body);
    expect(tag).toMatch(/^0x[0-9a-f]{64}$/);
    expect(secret).toMatch(/^0x[0-9a-f]{64}$/);
    expect(keccak256(secret)).toBe(tag); // the paid tag is a commitment to the secret
    expect(secret).not.toBe(tag);
    for (const end of ["/agents", "/mandate"]) {
      expect(body(end).subSecret).toBe(secret);
      expect("subTag" in body(end)).toBe(false);
      expect(JSON.stringify(body(end))).not.toContain(tag.slice(2));
    }
    expect("subSecret" in body("/agents/active")).toBe(false);
    expect("subTag" in body("/agents/active")).toBe(false);
  });
});
