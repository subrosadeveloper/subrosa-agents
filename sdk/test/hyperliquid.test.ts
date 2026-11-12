import { describe, expect, test } from "bun:test";
import { privateKeyToAccount } from "viem/accounts";
import { approveAgent, withdraw3TypedData } from "../src/venues/hyperliquid";

// Public test key from hyperliquid-python-sdk tests/signing_test.py; it holds nothing.
const KEY = "0x0123456789012345678901234567890123456789012345678901234567890123"; // test-key
const acct = privateKeyToAccount(KEY);
const split = (sig: string) => ({ r: sig.slice(2, 66), s: sig.slice(66, 130), v: parseInt(sig.slice(130, 132), 16) });

describe("hyperliquid user-signed payloads match the Python SDK", () => {
  test("withdraw3 (testnet) signature equals sign_withdraw_from_bridge_action vector", async () => {
    const { action, typedData } = withdraw3TypedData({ destination: "0x5e9ee1089755c3435139848e47e6635505d5a13a", amountUsd: "1", time: 1687816341423, mainnet: false });
    expect(action.type).toBe("withdraw3");
    expect(action.hyperliquidChain).toBe("Testnet");
    const sig = split(await acct.signTypedData(typedData as any));
    expect(sig).toEqual({ r: "8363524c799e90ce9bc41022f7c39b4e9bdba786e5f9c72b20e43e1462c37cf9", s: "58b1411a775938b83e29182e8ef74975f9054c8e97ebf5ec2dc8d51bfc893881", v: 28 });
  });
  test("withdraw3 rejects malformed input", () => {
    expect(() => withdraw3TypedData({ destination: "0x5e9ee1089755c3435139848e47e6635505d5a13a", amountUsd: "1e3", time: 1, mainnet: true })).toThrow();
    expect(() => withdraw3TypedData({ destination: "0x12", amountUsd: "1", time: 1, mainnet: true })).toThrow();
    expect(() => withdraw3TypedData({ destination: "0x5e9ee1089755c3435139848e47e6635505d5a13a", amountUsd: "1", time: 0, mainnet: true })).toThrow();
  });
  test("approveAgent typed data signs like sign_agent (named, testnet)", async () => {
    const { action, typedData } = approveAgent({ agentAddress: "0x5e9ee1089755c3435139848e47e6635505d5a13a", agentName: "sbrabc234", validUntilMs: 1765392000000, nonce: 1762800000000, mainnet: false }, 1762800000000);
    expect((action as any).agentName).toBe("sbrabc234 valid_until 1765392000000");
    const sig = split(await acct.signTypedData(typedData as any));
    expect(sig).toEqual({ r: "d5732893899c6a429143005cfdb7292834433a1f3217d9842960e6d1bca0d901", s: "7db44592059aa4c7936216f0e213897c4ef4a4575d1dc232ebe6b7afcb46b94e", v: 27 });
  });
});
