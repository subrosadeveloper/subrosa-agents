// D80 / handoff step 2: SpotDispatch sent empty adapter data, but UniswapV3Adapter decodes abi.encode(uint256 fee)
// and reverts on anything else, so every v3 swap would fail on chain. The adapterData option carries the fee tier.
// Spot itself stays off at launch (D80): the enclave builds no spot venue (its adapter factory refuses elysium-spot).
import { describe, expect, test } from "bun:test";
import { decodeAbiParameters, decodeFunctionData, parseAbi, type Address, type Hex } from "viem";
import { SpotDispatch, v3FeeData, type SpotRegistry, type SpotSender } from "../../src/venues/elysium-spot";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const VAULT = A(0x11), ADAPTER = A(0x12), USDC = A(0x13), WHYPE = A(0x14);
const reg: SpotRegistry = { isAdapter: async (a) => a === ADAPTER, isListedAsset: async (t) => t === USDC || t === WHYPE };
const SWAP = parseAbi(["function swap(address,address,address,uint256,bytes) returns (uint256)"]);
const order = { market: "HYPE", side: "buy" as const, usd: 1, reduceOnly: false, clientId: "0x1" };

function sent() {
  const out: Hex[] = [];
  const s: SpotSender = { send: async (_m, c) => { out.push(c.data); return { ok: true, tx: `0x${"ab".repeat(32)}` }; } };
  return { s, out };
}
const make = (s: SpotSender, adapterData?: Hex) => new SpotDispatch({ registry: reg, sender: s, adapter: ADAPTER, vaultOf: () => VAULT, tokens: { HYPE: WHYPE }, quote: { token: USDC, decimals: 6 }, ...(adapterData ? { adapterData } : {}) });

describe("spot adapter data (UniswapV3Adapter fee tier)", () => {
  test("with v3FeeData(500) the swap carries abi.encode(uint256 500), what UniswapV3Adapter decodes", async () => {
    const { s, out } = sent();
    expect((await make(s, v3FeeData(500)).send("m", order)).ok).toBe(true);
    const d = decodeFunctionData({ abi: SWAP, data: out[0]! }).args[4] as Hex;
    expect(d).toBe(`0x${"0".repeat(61)}1f4`);
    expect(decodeAbiParameters([{ type: "uint256" }], d)[0]).toBe(500n);
  });
  test("v3FeeData refuses a tier the adapter would revert on; bad bytes are refused at construction", () => {
    for (const f of [100, 500, 3000, 10_000]) expect(decodeAbiParameters([{ type: "uint256" }], v3FeeData(f))[0]).toBe(BigInt(f));
    for (const f of [0, 250, 1000, 100_000]) expect(() => v3FeeData(f)).toThrow("fee tier");
    expect(() => make(sent().s, "0x123" as Hex)).toThrow("bad adapter data");
    expect(() => make(sent().s, "zz" as Hex)).toThrow("bad adapter data");
  });
  test("unset stays empty data (an adapter that reads none)", async () => {
    const { s, out } = sent();
    await make(s).send("m", order);
    expect(decodeFunctionData({ abi: SWAP, data: out[0]! }).args[4]).toBe("0x");
  });
});
