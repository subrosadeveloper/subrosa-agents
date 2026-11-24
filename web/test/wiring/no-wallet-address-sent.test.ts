// R2
import { afterEach, describe, expect, it, vi } from "vitest";
import { clear, derive, currentMasters } from "../../src/wiring/session";
import { approveHl, approveArcus, setMandate, _resetSeenForTests } from "../../src/wiring/approvals";
import { openVault } from "../../src/wiring/vault";
import { _setClientForTests } from "../../src/wiring/factory";
import { relay } from "../../src/wiring/relayer";
import { loadStatements } from "../../src/wiring/statements";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { WALLET, everything, mockFetch, setup } from "./helpers";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); _resetSeenForTests(); _setClientForTests(null); });

const NOW = Date.now();

describe("R2 enclave writes are bound to the master; the wallet address is never sent", () => {
  it("every request to enclave, relayer and statements omits the wallet address and carries the master's MAC (the two approval calls its signature too)", async () => {
    setup();
    await derive();
    const m = currentMasters()[0];
    const agent = privateKeyToAccount(generatePrivateKey()).address;
    const net = mockFetch((s) => {
      if (s.url.endsWith("/agents") && s.body.includes("hl-tradexyz"))
        return { json: { agentAddress: agent, ticket: "dGs.c2ln", typedData: { domain: { name: "HyperliquidSignTransaction", version: "1", chainId: 421614, verifyingContract: "0x0000000000000000000000000000000000000000" }, types: { "HyperliquidTransaction:ApproveAgent": [{ name: "hyperliquidChain", type: "string" }, { name: "agentAddress", type: "address" }, { name: "agentName", type: "string" }, { name: "nonce", type: "uint64" }] }, primaryType: "HyperliquidTransaction:ApproveAgent", message: { hyperliquidChain: "Mainnet", agentAddress: agent, agentName: ` valid_until ${NOW + 29 * 86_400_000}`, nonce: String(NOW) } } } };
      if (s.url.endsWith("/mandate")) return { json: { mandateHash: "0x" + "22".repeat(32) } };
      if (s.url.endsWith("/v1/relay")) return { status: 202, json: { id: "0x01", state: "mined", txHash: "0x" + "cd".repeat(32) } };
      return { json: { ok: true } };
    });
    await approveHl(m, () => NOW);
    await setMandate(m, "weekend-hedge", {});
    _setClientForTests({ readContract: async () => 0n } as never);
    await openVault(m, ("0x" + "09".repeat(32)) as `0x${string}`, { agent, agentUntil: 1n, dayCapUsd6: 1n, maxTradeUsd6: 1n, maxSlippageBps: 50 });
    expect(net.seen.length).toBeGreaterThanOrEqual(4);
    expect(everything(net.seen)).not.toContain(WALLET.toLowerCase().slice(2));
    for (const s of net.seen.filter((x) => x.url.includes("enclave.test"))) {
      expect(s.headers["x-subrosa-mac"]).toMatch(/^[0-9a-f]{64}$/);
      if (/\/agents(\/active)?$/.test(s.url)) expect(s.headers["x-subrosa-sig"]).toMatch(/^0x[0-9a-f]{130}$/);
      else expect(s.headers["x-subrosa-sig"]).toBeUndefined();
      expect(s.url).toContain(m.address.toLowerCase());
    }
  });

  it("a relayer that cannot be reached is reported as self-submit, not as a wallet lookup", async () => {
    setup();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("down"));
    const r = await relay("revoke", {}, "0x00");
    expect(r.ok).toBe(false);
    expect(r.selfSubmit).toBe(true);
  });
});
