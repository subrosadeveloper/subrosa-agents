// Todo 25: Connect derives the per-master request key; the signed /agents call carries it once, and every enclave call
// (approvals, mandate, the exit's brake) carries x-subrosa-mac = HMAC-SHA256(reqKey, message \n signature).
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { clear, derive, currentMasters } from "../../src/wiring/session";
import { approveHl, setMandate, _resetSeenForTests } from "../../src/wiring/approvals";
import { enclaveCall, sha256Hex } from "../../src/wiring/auth";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { requestKey, rootFromSignature, DERIVE_MESSAGE } from "../../../sdk/src/derive";
import { brand } from "../../src/sdk";
import { walletAccount, mockFetch, setup } from "./helpers";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); _resetSeenForTests(); });
const NOW = Date.now();

describe("todo 25 request MAC", () => {
  it("sends the derived request key once (in /agents) and a valid MAC on every enclave call", async () => {
    setup();
    await derive();
    const m = currentMasters()[0];
    const root = rootFromSignature(await walletAccount.signMessage({ message: DERIVE_MESSAGE(brand.name) }));
    const key = requestKey(root, m.index);
    const agent = privateKeyToAccount(generatePrivateKey()).address;
    const net = mockFetch((s) => {
      if (s.url.endsWith("/agents")) return { json: { agentAddress: agent, typedData: { domain: { name: "HyperliquidSignTransaction", version: "1", chainId: 421614, verifyingContract: "0x0000000000000000000000000000000000000000" }, types: { "HyperliquidTransaction:ApproveAgent": [{ name: "hyperliquidChain", type: "string" }, { name: "agentAddress", type: "address" }, { name: "agentName", type: "string" }, { name: "nonce", type: "uint64" }] }, primaryType: "HyperliquidTransaction:ApproveAgent", message: { hyperliquidChain: "Mainnet", agentAddress: agent, agentName: ` valid_until ${NOW + 29 * 86_400_000}`, nonce: String(NOW) } } } };
      if (s.url.endsWith("/mandate")) return { json: { mandateHash: "0x" + "22".repeat(32) } };
      return { json: { ok: true } };
    });
    await approveHl(m, () => NOW);
    await setMandate(m, "weekend-hedge", {});
    await enclaveCall(m, "POST", `/v1/masters/${m.address.toLowerCase()}/reduce-only`, { on: true });
    const calls = net.seen.filter((x) => x.url.includes("enclave.test"));
    expect(calls.length).toBeGreaterThanOrEqual(4);
    const withKey = calls.filter((s) => s.body.toLowerCase().includes(key.slice(2)));
    expect(withKey.map((s) => new URL(s.url).pathname)).toEqual([`/v1/masters/${m.address.toLowerCase()}/agents`]);
    expect(JSON.parse(withKey[0].body).reqKey).toBe(key);
    for (const s of calls) {
      const path = new URL(s.url).pathname, sig = s.headers["x-subrosa-sig"].toLowerCase();
      const msg = `${s.method}\n${path}\n${sha256Hex(s.method === "GET" ? "" : s.body)}\n${s.headers["x-subrosa-ts"]}\n${sig}`;
      const want = createHmac("sha256", Buffer.from(key.slice(2), "hex")).update(msg).digest("hex");
      expect(s.headers["x-subrosa-mac"]).toBe(want);
      // the key itself never travels in a header
      expect(JSON.stringify(s.headers).toLowerCase()).not.toContain(key.slice(2));
    }
  });

  it("request keys are per master and differ from every other derived value", async () => {
    const root = rootFromSignature(await walletAccount.signMessage({ message: DERIVE_MESSAGE(brand.name) }));
    const ks = new Set(Array.from({ length: 10 }, (_, i) => requestKey(root, i)));
    expect(ks.size).toBe(10);
  });
});
