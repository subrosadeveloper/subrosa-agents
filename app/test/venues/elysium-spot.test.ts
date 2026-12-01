// Elysium spot via AgentVault (B:122, B:183): the exec child becomes AgentVault.swap on a listed adapter only, with
// the spec's 1% default slippage and the plan's caps in the vault policy.
import { describe, expect, test } from "bun:test";
import { decodeFunctionData, parseAbi, type Address } from "viem";
import { DEFAULT_SPOT_SLIPPAGE_BPS, spotPolicy, spotSwapCall, type SpotRegistry } from "../../src/venues/elysium-spot";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const VAULT = A(1), ADAPTER = A(2), USDC = A(3), TOKEN = A(4), OTHER = A(5);
const reg = (adapters: Address[], assets: Address[]): SpotRegistry => ({
  isAdapter: async (a) => adapters.includes(a), isListedAsset: async (t) => assets.includes(t),
});
const child = { vault: VAULT, adapter: ADAPTER, tokenIn: USDC, tokenOut: TOKEN, amountIn: 1_000_000n, data: "0x" as const };

describe("Elysium spot: AgentVault.swap", () => {
  test("a listed adapter and listed tokens give exactly AgentVault.swap(adapter, in, out, amount, data) on the vault", async () => {
    const r = await spotSwapCall(child, reg([ADAPTER], [USDC, TOKEN]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.to.toLowerCase()).toBe(VAULT);
    const d = decodeFunctionData({ abi: parseAbi(["function swap(address,address,address,uint256,bytes) returns (uint256)"]), data: r.data });
    expect(d.functionName).toBe("swap");
    expect(d.args.map(String).map((x) => x.toLowerCase())).toEqual([ADAPTER, USDC, TOKEN, "1000000", "0x"]);
  });
  test("refused: an unlisted adapter, an unlisted token, a registry read failure, a zero or same-token child", async () => {
    expect(await spotSwapCall(child, reg([], [USDC, TOKEN]))).toEqual({ ok: false, code: "not_listed" });
    expect(await spotSwapCall({ ...child, tokenOut: OTHER }, reg([ADAPTER], [USDC, TOKEN]))).toEqual({ ok: false, code: "not_listed" });
    expect(await spotSwapCall(child, { isAdapter: async () => { throw new Error("rpc"); }, isListedAsset: async () => true })).toEqual({ ok: false, code: "not_listed" });
    expect(await spotSwapCall({ ...child, amountIn: 0n }, reg([ADAPTER], [USDC, TOKEN]))).toEqual({ ok: false, code: "bad_child" });
    expect(await spotSwapCall({ ...child, tokenOut: USDC }, reg([ADAPTER], [USDC, TOKEN]))).toEqual({ ok: false, code: "bad_child" });
  });
  test("policy: 1% default slippage, dayCap and maxTrade from the plan, bounds enforced", () => {
    const p = spotPolicy({ agent: A(9), agentUntil: 1n, dayCapUsd6: 5_000_000_000n, maxTradeUsd6: 500_000_000n });
    expect(DEFAULT_SPOT_SLIPPAGE_BPS).toBe(100);
    expect(p.maxSlippageBps).toBe(100);
    expect([p.dayCapUsd6, p.maxTradeUsd6]).toEqual([5_000_000_000n, 500_000_000n]);
    expect(() => spotPolicy({ agent: A(9), agentUntil: 1n, dayCapUsd6: 1n, maxTradeUsd6: 2n })).toThrow("maxTrade");
    expect(() => spotPolicy({ agent: A(9), agentUntil: 1n, dayCapUsd6: 2n, maxTradeUsd6: 1n, slippageBps: 2001 })).toThrow("slippage");
  });
});
