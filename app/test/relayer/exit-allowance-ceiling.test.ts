// ER-2 regression (audit-grade PoC exit-relayer/poc-allowance-drain): per-vault daily exit allowances were paid
// outside every gas budget, so sybil vaults recycling 1 wei vault-to-vault got relayed withdraws every day, forever,
// with the pool at zero and no alert. Now: dust and vault-to-vault moves never use the allowance (or the pool);
// allowance-paid gas has its own global daily ceiling with an ops alert; past it an exit still gets the self-submit
// hint (never an outright refusal), and a revoke that stops a live agent is still always relayed.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createWalletClient, http } from "viem";
import { art, deadline, deployStack, fund, listToken, mint, newHotWallet, newOwner, nonceOf, openDirect, post, relayer, salt, settle, signRevoke, signWithdraw, startAnvil, LOOSE, type Chain, type HotWallet, type Stack } from "./helpers";

let ch: Chain, s: Stack; const wallets: HotWallet[] = [];
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); });
afterAll(() => { ch?.kill(); for (const w of wallets) w.cleanup(); });
const UNIT = 1_000_000n; // one whole token (6 decimals)
const CEILING = 250_000; // about two relayed withdraws a day, for every vault together

test("ER-2: N sybil vaults x D days of dust and vault-to-vault withdraws are never relayed; allowance gas stays under its daily ceiling, with an alert", async () => {
  const h = newHotWallet(); wallets.push(h); await fund(ch, h.account.address);
  const w = createWalletClient({ transport: http(ch.rpc), account: ch.deployer, chain: null as any });
  const { abi, bytecode } = art("MockERC20");
  const hash = await w.deployContract({ abi, bytecode, args: ["T2", "T2", 6], gas: 8_000_000n, account: ch.deployer, chain: null } as any);
  const t2 = (await ch.pub.waitForTransactionReceipt({ hash })).contractAddress!;
  await listToken(ch, s, t2);
  const tokens = [s.token, t2];
  let t = 1_000_000_000 * 1000; // ms, start of a UTC day
  const alerts: string[] = [];
  const r = relayer(ch, s, { account: h.account, now: () => t, alert: (x: string) => { alerts.push(x); }, limits: { ...LOOSE, gasPerHour: 0, gasPerDay: 0, allowanceGasPerDay: CEILING } });
  const syb: { o: any; a: `0x${string}`; b: `0x${string}` }[] = [];
  for (let i = 0; i < 5; i++) {
    const o = newOwner();
    const a = await openDirect(ch, s, o, salt(`ca${i}`)), b = await openDirect(ch, s, o, salt(`cb${i}`));
    for (const tk of tokens) { await mint(ch, tk, a, 5n * UNIT); await mint(ch, tk, b, 1n); }
    syb.push({ o, a, b });
  }
  const DAYS = 3;
  let paidDays = 0;
  for (let d = 0; d < DAYS; d++) {
    const bal0 = await ch.pub.getBalance({ address: h.account.address });
    // 1. The PoC's shuffle: 1 wei vault-to-vault (dust) and a whole token into another vault. Never relayed.
    for (const { o, a, b } of syb) for (const [from, to, amt] of [[b, a, 1n], [a, b, UNIT]] as const) for (const tk of tokens) {
      const res = await post(r, await signWithdraw(o, s, from, tk, to, amt, await nonceOf(ch, s, o.address), await deadline(ch, 86_400 * 30)));
      expect(res.status).toBe(400); expect(res.json.code).toBe("dust"); expect(res.json.hint).toBe("self-submit"); expect(res.json.guide).toBeDefined();
    }
    expect(await ch.pub.getBalance({ address: h.account.address })).toBe(bal0); // nothing relayed, nothing paid
    // 2. Real exits (a whole token to the owner) from every vault: the allowance pays until the global ceiling.
    let relayed = 0, hinted = 0, gasUsed = 0n;
    for (const { o, a } of syb) for (const tk of tokens) {
      const res = await post(r, await signWithdraw(o, s, a, tk, o.address, UNIT, await nonceOf(ch, s, o.address), await deadline(ch, 86_400 * 30)));
      if (res.status === 429) { expect(res.json.hint).toBe("self-submit"); hinted++; continue; }
      expect(res.status).toBe(202);
      await settle(r, [res.json.id], 100);
      const it = r.items.get(res.json.id)!;
      expect(it.state).toBe("mined"); relayed++;
      for (const hx of it.hashes) { const rc = await ch.pub.getTransactionReceipt({ hash: hx }).catch(() => undefined); if (rc?.status === "success") gasUsed += rc.gasUsed; }
    }
    expect(relayed).toBeGreaterThan(0); expect(hinted).toBeGreaterThan(0);
    expect(Number(gasUsed)).toBeLessThanOrEqual(CEILING);
    const m = await r.metrics();
    const used = Number(/relayer_allowance_gas_used\{window="day"\} (\d+)/.exec(m)![1]);
    expect(used).toBeGreaterThan(0); expect(used).toBeLessThanOrEqual(CEILING);
    expect(m).toContain(`relayer_allowance_gas_ceiling ${CEILING}`);
    expect(m).toContain('relayer_gas_budget_used{window="day"} 0');
    // 3. Past the ceiling, stopping a live agent is still relayed.
    const { o, a } = syb[d];
    const rv = await post(r, await signRevoke(o, s, a, await nonceOf(ch, s, o.address), await deadline(ch)));
    expect(rv.status).toBe(202); expect(rv.json.hint).toBeUndefined();
    await settle(r, [rv.json.id], 100);
    expect(r.items.get(rv.json.id)!.state).toBe("mined");
    paidDays++;
    t += 86_400_000; // next UTC day: allowances and the ceiling reset
  }
  expect(paidDays).toBe(DAYS);
  // one alert per UTC day the ceiling was reached, and none for the dust or vault-to-vault refusals
  expect(alerts.filter((x) => x.includes("allowance ceiling")).length).toBe(DAYS);
  expect(alerts.filter((x) => x.includes("gas pool used up")).length).toBe(0);
}, 300_000);
