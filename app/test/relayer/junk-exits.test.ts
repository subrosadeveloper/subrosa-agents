// r2-r2_relayer-03: junk exits cannot spend the RPC budget. A routed IPv6 /48 shares one exit bucket across all its
// /64s, an unknown client (proxy sent no client address) gets its own strict bucket that known clients' exits never
// share, and the reads before the signature check are cached (block time, vault owner, owner nonce).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, post, relayer, rpcProxy, salt, signRevoke, signWithdraw, startAnvil, LOOSE, type Chain, type HotWallet, type Stack, CENT } from "./helpers";

let ch: Chain, s: Stack, hw: HotWallet;
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); await fund(ch, hw.account.address); });
afterAll(() => { ch?.kill(); hw?.cleanup(); });
// the shipped exit budgets per /64, per /48 and for unknown clients
const STRICT = { ...LOOSE, exitPerIp: { perMin: 60, burst: 60 }, exitPer48: { perMin: 240, burst: 240 }, exitUnknown: { perMin: 60, burst: 60 } };
const junkSig = () => ("0x" + "11".repeat(64) + "1b") as `0x${string}`;

test("r2-relayer-03 10,000 bad-signature exits from one /48 cause at most 30 RPC calls", async () => {
  const px = rpcProxy(ch.rpc);
  try {
    const o = newOwner(); const vault = await openDirect(ch, s, o, salt("junk48"));
    const r = relayer(ch, s, { rpcUrl: px.url, limits: STRICT });
    const dl = await deadline(ch, 86400);
    const before = px.calls.length;
    let bad = 0, limited = 0;
    for (let i = 0; i < 10_000; i++) {
      const res = await post(r, { kind: "revoke", args: { vault, deadline: dl }, sig: junkSig() }, { "X-Forwarded-For": `2001:db8:77:${(i % 65536).toString(16)}::1` });
      if (res.json.code === "bad_sig") bad++; else if (res.status === 429) limited++;
    }
    expect(bad + limited).toBe(10_000);
    expect(px.calls.length - before).toBeLessThanOrEqual(30);
  } finally { px.stop(); }
}, 60_000);

test("r2-relayer-03 an unknown client has its own strict exit bucket; known clients' exits never share it", async () => {
  const o = newOwner(); const vault = await openDirect(ch, s, o, salt("unknown"));
  const r = relayer(ch, s, { account: hw.account, limits: STRICT });
  const dl = await deadline(ch, 86400);
  let limited = 0;
  for (let i = 0; i < 300; i++) {
    const res = await post(r, { kind: "revoke", args: { vault, deadline: dl }, sig: junkSig() }, {}, {}); // no peer address
    if (res.status === 429) { limited++; expect(res.json.hint).toBe("self-submit"); }
  }
  expect(limited).toBeGreaterThan(0); // pooled and bounded, not unlimited
  // a known client's real exit still goes through
  const u = newOwner(); const vu = await openDirect(ch, s, u, salt("known")); await mint(ch, s.token, vu, 5n * CENT);
  const w = await post(r, await signWithdraw(u, s, vu, s.token, u.address, 5n * CENT, await nonceOf(ch, s, u.address), await deadline(ch)), { "X-Forwarded-For": "198.51.100.7" });
  expect(w.status).toBe(202);
  // an unknown client's real exit is never refused outright: queued, or answered with the self-submit hint
  const rv = await post(r, await signRevoke(o, s, vault, await nonceOf(ch, s, o.address), await deadline(ch)), {}, {});
  if (rv.status !== 202) { expect(rv.status).toBe(429); expect(rv.json.hint).toBe("self-submit"); }
});

test("r2-relayer-03 a valid exit replayed over the per-vault budget is refused before the simulation reads", async () => {
  const px = rpcProxy(ch.rpc);
  try {
    const u = newOwner(); const vu = await openDirect(ch, s, u, salt("replay")); await mint(ch, s.token, vu, 5n * CENT);
    const r = relayer(ch, s, { rpcUrl: px.url, limits: { ...LOOSE, exitPerVault: { perMin: 1, burst: 1 } } });
    const n = await nonceOf(ch, s, u.address);
    expect((await post(r, await signWithdraw(u, s, vu, s.token, u.address, 1n * CENT, n, await deadline(ch)))).status).toBe(202);
    const before = px.calls.length;
    for (let i = 0; i < 50; i++) {
      const res = await post(r, await signWithdraw(u, s, vu, s.token, u.address, 1n * CENT, n + 1n, await deadline(ch, 7200 + i)));
      expect(res.status).toBe(429); expect(res.json.hint).toBe("self-submit");
    }
    expect(px.calls.filter((c, i) => i >= before && (c === "eth_call" || c === "eth_estimateGas")).length).toBe(0);
  } finally { px.stop(); }
});
