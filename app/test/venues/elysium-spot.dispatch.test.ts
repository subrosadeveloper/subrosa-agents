// Claim 3 (Backend B:122): a quiet-dip mandate may name elysium-spot; the runner sends its children through
// SpotDispatch -> spotSwapCall (listed adapter and tokens only, read from the registry) -> AgentVault.swap on the
// master's own vault. Unconfigured or unlisted = refused, never sent.
import { describe, expect, test } from "bun:test";
import { decodeFunctionData, parseAbi, type Address, type Hex } from "viem";
import { SpotDispatch, registryReader, type SpotRegistry, type SpotSender, type SpotVenue } from "../../src/venues/elysium-spot";
import { parseMandate } from "../../src/mandate/parse";
import { MON_RTH, addMaster, makeEnv } from "../enclave/helpers";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const VAULT = A(0x11), ADAPTER = A(0x12), USDC = A(0x13), AAPL_T = A(0x14), REGISTRY = A(0x15);
const reg = (adapters: Address[], assets: Address[]): SpotRegistry => ({ isAdapter: async (a) => adapters.includes(a), isListedAsset: async (t) => assets.includes(t) });
const SWAP = parseAbi(["function swap(address,address,address,uint256,bytes) returns (uint256)"]);

function sender() {
  const sent: { masterId: string; to: Address; data: Hex }[] = [];
  const s: SpotSender = { send: async (masterId, c) => { sent.push({ masterId, ...c }); return { ok: true, tx: `0x${"ab".repeat(32)}` }; } };
  return { s, sent };
}
const dispatch = (r: SpotRegistry, s: SpotSender, vault: Address | null = VAULT) =>
  new SpotDispatch({ registry: r, sender: s, adapter: ADAPTER, vaultOf: () => vault ?? undefined, tokens: { AAPL: AAPL_T }, quote: { token: USDC, decimals: 6 } });

describe("claim 3: Elysium spot dispatch", () => {
  test("parse: quiet-dip on elysium-spot is accepted (spec B:122 over D45/D46)", () => {
    const m = parseMandate("quiet-dip", { watchlist: ["AAPL"], dipPct: 5, weeklyLimitUsd: 1000, venue: "elysium-spot" }, 1, "testnet");
    expect((m.params as { venue: string }).venue).toBe("elysium-spot");
  });

  test("registryReader reads isAdapter and asset(t).listed on the registry", async () => {
    const calls: string[] = [];
    const r = registryReader({ readContract: async (a) => { calls.push(`${a.address}|${a.functionName}|${a.args[0]}`); return a.functionName === "isAdapter" ? a.args[0] === ADAPTER : { listed: a.args[0] === AAPL_T, fixedUsd: false, decimals: 18, source: A(9) }; } }, REGISTRY);
    expect(await r.isAdapter(ADAPTER)).toBe(true);
    expect(await r.isAdapter(A(99))).toBe(false);
    expect(await r.isListedAsset(AAPL_T)).toBe(true);
    expect(await r.isListedAsset(USDC)).toBe(false);
    expect(calls.every((c) => c.startsWith(REGISTRY))).toBe(true);
  });

  test("a buy becomes AgentVault.swap(adapter, USDC, token, usd in 6 decimals) on the master's vault", async () => {
    const { s, sent } = sender();
    const r = await dispatch(reg([ADAPTER], [USDC, AAPL_T]), s).send("m", { market: "AAPL", side: "buy", usd: 12.34, reduceOnly: false, clientId: "0x1" });
    expect(r.ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to.toLowerCase()).toBe(VAULT);
    const d = decodeFunctionData({ abi: SWAP, data: sent[0]!.data });
    expect(d.args.map(String).map((x) => x.toLowerCase())).toEqual([ADAPTER, USDC, AAPL_T, "12340000", "0x"]);
  });

  test("refused, nothing sent: unlisted adapter, unlisted token, unknown symbol, no vault, a sell", async () => {
    const { s, sent } = sender();
    const o = { market: "AAPL", side: "buy" as const, usd: 10, reduceOnly: false, clientId: "0x1" };
    expect(await dispatch(reg([], [USDC, AAPL_T]), s).send("m", o)).toEqual({ ok: false, code: "not_listed" });
    expect(await dispatch(reg([ADAPTER], [USDC]), s).send("m", o)).toEqual({ ok: false, code: "not_listed" });
    expect(await dispatch(reg([ADAPTER], [USDC, AAPL_T]), s).send("m", { ...o, market: "NVDA" })).toEqual({ ok: false, code: "not_listed" });
    expect(await dispatch(reg([ADAPTER], [USDC, AAPL_T]), s, null).send("m", o)).toEqual({ ok: false, code: "no_vault" });
    expect(await dispatch(reg([ADAPTER], [USDC, AAPL_T]), s).send("m", { ...o, side: "sell" })).toEqual({ ok: false, code: "spot_buy_only" });
    expect(sent).toHaveLength(0);
  });

  async function runOnce(spot?: SpotVenue) {
    const env = await makeEnv({ nowMs: MON_RTH });
    const r = env.runner as unknown as { o: { config: { policy: { venues: string[] } }; spot?: SpotVenue } };
    r.o.config = { ...r.o.config, policy: { ...r.o.config.policy, venues: [...r.o.config.policy.venues, "elysium-spot"] } };
    if (spot) r.o.spot = spot;
    env.feeds.snap = { prices: { AAPL: 90 }, highs20d: { AAPL: 100 }, stockExposureUsd: {}, refuseNewRisk: () => null };
    await addMaster(env, MON_RTH, "quiet-dip", { watchlist: ["AAPL"], dipPct: 5, weeklyLimitUsd: 1000, venue: "elysium-spot" });
    const ticks = [];
    for (let i = 0; i < 30; i++) ticks.push(await env.runner.tick(MON_RTH + i * 60_000));
    return { env, sent: ticks.reduce((a, t) => a + t.sent, 0), reject: ticks.reduce((a, t) => a + t.reject, 0) };
  }

  test("runner: a quiet-dip dip on elysium-spot sends its children as AgentVault.swap through the spot venue", async () => {
    const { s, sent } = sender();
    const r = await runOnce(dispatch(reg([ADAPTER], [USDC, AAPL_T]), s));
    expect(sent.length).toBeGreaterThan(0);
    expect(r.sent).toBe(sent.length);
    for (const c of sent) {
      expect(c.to.toLowerCase()).toBe(VAULT);
      expect(decodeFunctionData({ abi: SWAP, data: c.data }).functionName).toBe("swap");
    }
  });

  test("runner: without a spot venue every elysium-spot intent is refused and nothing is sent", async () => {
    const r = await runOnce(undefined);
    expect(r.sent).toBe(0);
    expect(r.reject).toBeGreaterThan(0); // key_expired: no spot venue configured
  });

  test("runner: a token the registry does not list is never sent (the child fails not_listed)", async () => {
    const { s, sent } = sender();
    const r = await runOnce(dispatch(reg([ADAPTER], [USDC]), s));
    expect(sent).toHaveLength(0);
    expect(r.sent).toBe(0);
    expect(r.env.logLines.some((l) => l.includes("venue=elysium-spot code=not_listed"))).toBe(true);
  });
});
