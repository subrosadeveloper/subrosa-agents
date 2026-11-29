// Row 79 (Backend B:220): the exit sends HyperCore funds back to the master's HyperEVM address, signed by the master,
// never the agent; the payload is built with every service down (no fetch at all).
import { afterEach, describe, expect, test } from "bun:test";
import { privateKeyToAccount } from "viem/accounts";
import { recoverTypedDataAddress } from "viem";
import { HL_AGENT_ACTIONS, HL_REFUSED_ACTIONS, HL_USDC_SYSTEM_ADDRESS, hyperCoreToEvmTypedData } from "../src/venues/hyperliquid";

const MASTER = privateKeyToAccount("0x0123456789012345678901234567890123456789012345678901234567890123"); // test-key, holds nothing
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

describe("HyperCore -> master's HyperEVM address", () => {
  test("a sendAsset of USDC to the USDC system address, spot side, from the named dex; the master's signature recovers", async () => {
    globalThis.fetch = (() => { throw new Error("services down"); }) as unknown as typeof fetch;
    for (const sourceDex of ["", "xyz"]) {
      const { action, typedData } = hyperCoreToEvmTypedData({ sourceDex, amountUsd: "12.5", nonce: 1764460000000, mainnet: true });
      expect(action).toMatchObject({ type: "sendAsset", destination: HL_USDC_SYSTEM_ADDRESS, sourceDex, destinationDex: "spot",
        token: "USDC:0x6d1e7cde53ba9467b783cb7c530ce054", amount: "12.5", fromSubAccount: "", nonce: 1764460000000, hyperliquidChain: "Mainnet" });
      const sig = await MASTER.signTypedData(typedData as never);
      expect(await recoverTypedDataAddress({ ...(typedData as never), signature: sig })).toBe(MASTER.address);
    }
    expect(hyperCoreToEvmTypedData({ sourceDex: "", amountUsd: "1", nonce: 1, mainnet: false }).action.token).toBe("USDC:0xeb62eee3685fc4c43992febcd9e75443");
  });
  test("our agent signer can never sign it", () => {
    expect((HL_AGENT_ACTIONS as readonly string[]).includes("sendAsset")).toBe(false);
    expect((HL_REFUSED_ACTIONS as readonly string[]).includes("sendAsset")).toBe(true);
  });
  test("malformed input is refused; no amount floor, pause or allow-list", () => {
    expect(() => hyperCoreToEvmTypedData({ sourceDex: "", amountUsd: "0", nonce: 1, mainnet: true })).toThrow();
    expect(() => hyperCoreToEvmTypedData({ sourceDex: "", amountUsd: "1e3", nonce: 1, mainnet: true })).toThrow();
    expect(() => hyperCoreToEvmTypedData({ sourceDex: "spot", amountUsd: "1", nonce: 1, mainnet: true })).toThrow();
    expect(() => hyperCoreToEvmTypedData({ sourceDex: "", amountUsd: "1", nonce: 0, mainnet: true })).toThrow();
    expect(hyperCoreToEvmTypedData({ sourceDex: "", amountUsd: "0.000001", nonce: 1, mainnet: true }).action.amount).toBe("0.000001");
  });
});
