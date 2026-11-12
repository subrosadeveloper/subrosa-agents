// R2 regression (rescore, from the ER-2 fix): the global allowance ceiling could be used up by recycling to oneself.
// Anyone could withdraw 0.01 of a token to their own address once per vault per day and, across many cheap vaults, use
// up the ceiling; honest withdraws then got 429 until 00:00 UTC. Now: an allowance-paid withdraw needs a minimum value
// (RELAYER_ALLOWANCE_MIN_PERMILLE, default 0.1 of a whole token), vaults that held no value before today share only
// part of the ceiling (RELAYER_ALLOWANCE_FRESH_PCT), and opens are relayed only for vaults that already hold value.
// An exit nobody pays for still gets the self-submit hint, never an outright refusal.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { CENT, deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, policy, post, postBare, relayer, salt, settle, signOpen, signRevoke, signWithdraw, startAnvil, vaultOf, LOOSE, type Chain, type HotWallet, type Stack } from "./helpers";

let ch: Chain, s: Stack; const wallets: HotWallet[] = [];
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); });
afterAll(() => { ch?.kill(); for (const w of wallets) w.cleanup(); });
const UNIT = 1_000_000n; // one whole token (6 decimals)
const CEILING = 400_000; // a few relayed withdraws a day, for every vault together
const chainMs = async () => Number((await ch.pub.getBlock()).timestamp) * 1000;

test("R2: many fresh vaults recycling 0.01 (and then 1 token) to their own addresses; a long-funded vault's withdraw is still relayed", async () => {
  const h = newHotWallet(); wallets.push(h); await fund(ch, h.account.address);
  // The honest vault: funded, then two days pass, so it held value before today.
  const honest = newOwner();
  const hv = await openDirect(ch, s, honest, salt("honest"));
  await mint(ch, s.token, hv, 50n * UNIT);
  await ch.rpcReq("evm_increaseTime", [2 * 86_400]); await ch.rpcReq("evm_mine");
  const t = await chainMs();
  const r = relayer(ch, s, { account: h.account, now: () => t, limits: { ...LOOSE, gasPerHour: 0, gasPerDay: 0, allowanceGasPerDay: CEILING } });
  // 1. Forty fresh vaults, created today, each recycling 0.01 to its own owner's address.
  let paidDust = 0;
  for (let i = 0; i < 40; i++) {
    const o = newOwner();
    const v = await openDirect(ch, s, o, salt(`dust${i}`));
    await mint(ch, s.token, v, CENT);
    const res = await post(r, await signWithdraw(o, s, v, s.token, o.address, CENT, await nonceOf(ch, s, o.address), await deadline(ch)));
    if (res.status === 202) { paidDust++; continue; }
    expect(res.status).toBe(429); expect(res.json.hint).toBe("self-submit"); expect(res.json.guide).toBeDefined();
  }
  expect(paidDust).toBe(0); // 0.01 is under the allowance minimum; with the pool at zero nobody pays
  // 2. Fresh vaults recycling a whole token to themselves: they share only part of the ceiling.
  let paidFresh = 0;
  const ids: string[] = [];
  for (let i = 0; i < 12; i++) {
    const o = newOwner();
    const v = await openDirect(ch, s, o, salt(`fresh${i}`));
    await mint(ch, s.token, v, UNIT);
    const res = await post(r, await signWithdraw(o, s, v, s.token, o.address, UNIT, await nonceOf(ch, s, o.address), await deadline(ch)));
    if (res.status === 202) { paidFresh++; ids.push(res.json.id); continue; }
    expect(res.status).toBe(429); expect(res.json.hint).toBe("self-submit");
  }
  expect(paidFresh).toBeGreaterThan(0); expect(paidFresh).toBeLessThan(12);
  // 3. The long-funded vault's withdraw is still relayed, and its revoke of a live agent too.
  const w = await post(r, await signWithdraw(honest, s, hv, s.token, honest.address, 10n * UNIT, await nonceOf(ch, s, honest.address), await deadline(ch)));
  expect(w.status).toBe(202); expect(w.json.hint).toBeUndefined();
  await settle(r, [...ids, w.json.id], 200);
  expect(r.items.get(w.json.id)!.state).toBe("mined");
  expect(r.items.get(w.json.id)!.chk.established).toBe(true); // it held value before today: the full ceiling is its
  for (const [, it] of r.items) if (ids.includes(it.id)) expect(it.chk.established).toBe(false);
  expect(await ch.pub.readContract({ address: s.token, abi: s.tokenAbi, functionName: "balanceOf", args: [honest.address] })).toBe(10n * UNIT);
  const rv = await post(r, await signRevoke(honest, s, hv, await nonceOf(ch, s, honest.address), await deadline(ch)));
  expect(rv.status).toBe(202);
}, 300_000);

test("R2: an open is relayed only for a vault address that already holds value", async () => {
  const h = newHotWallet(); wallets.push(h); await fund(ch, h.account.address);
  const r = relayer(ch, s, { account: h.account, valueTokens: [s.token] } as any);
  const o = newOwner(); const sl = salt("open-empty");
  const res = await postBare(r, await signOpen(o, s, sl, policy(newOwner().address), await nonceOf(ch, s, o.address), await deadline(ch)), { "CF-IPCountry": "DE" });
  expect(res.status).toBe(400); expect(res.json.code).toBe("not_relayed");
  await mint(ch, s.token, await vaultOf(ch, s, o.address, sl), CENT); // dust is not value
  expect((await postBare(r, await signOpen(o, s, sl, policy(newOwner().address), await nonceOf(ch, s, o.address), await deadline(ch)))).status).toBe(400);
  await mint(ch, s.token, await vaultOf(ch, s, o.address, sl), UNIT);
  const ok = await postBare(r, await signOpen(o, s, sl, policy(newOwner().address), await nonceOf(ch, s, o.address), await deadline(ch)));
  expect(ok.status).toBe(202);
  await settle(r, [ok.json.id]);
  expect(r.items.get(ok.json.id)!.state).toBe("mined");
}, 120_000);

test("R2: env defaults and checks for the new allowance settings", async () => {
  const { parseEnv, limitsFrom } = await import("../../src/relayer/env");
  const base = { RELAYER_RPC_URL: "http://127.0.0.1:8545", CHAIN_ID: "31337", MAX_FEE_GWEI: "5" };
  const e = parseEnv(base);
  expect(limitsFrom(e).allowanceMinPermille).toBe(100); expect(limitsFrom(e).allowanceFreshPct).toBe(50);
  expect(e.RELAYER_VALUE_TOKENS).toEqual([]);
  const tk = "0x00000000000000000000000000000000000000aa";
  expect(parseEnv({ ...base, RELAYER_VALUE_TOKENS: ` ${tk} ,` }).RELAYER_VALUE_TOKENS.length).toBe(1);
  expect(() => parseEnv({ ...base, RELAYER_VALUE_TOKENS: "0x12" })).toThrow();
  expect(() => parseEnv({ ...base, RELAYER_ALLOWANCE_FRESH_PCT: "0" })).toThrow();
  expect(() => parseEnv({ ...base, RELAYER_ALLOWANCE_FRESH_PCT: "101" })).toThrow();
  expect(() => parseEnv({ ...base, RELAYER_ALLOWANCE_MIN_PERMILLE: "0" })).toThrow();
});
