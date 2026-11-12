// RC3 (r1-relayer-01, r1-relayer-03): request budgets, body and signature bounds, a per-owner cap on actions in
// flight, and no free no-op exits. Exits keep their own, larger budget: a flood of opens never uses it up, and an exit
// over budget is told to self-submit (the same signature works on chain).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, policy, post, relayer, rpcProxy, salt, settle, signOpen, signRevoke, signWithdraw, startAnvil, type Chain, type HotWallet, type Stack, CENT } from "./helpers";

let ch: Chain, s: Stack, hw: HotWallet;
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); await fund(ch, hw.account.address); });
afterAll(() => { ch?.kill(); hw?.cleanup(); });

// The shipped defaults (relayer.env.example), written out so this file does not depend on the module under test.
const DEFAULTS = {
  exitPerIp: { perMin: 60, burst: 60 }, exitPerVault: { perMin: 20, burst: 20 },
  openPerIp: { perMin: 6, burst: 6 }, openPerOwner: { perMin: 4, burst: 4 },
  exitPendingPerOwner: 8, openPendingPerOwner: 3,
};
const T0 = Date.now();
const frozen = () => T0; // budgets refill with time; a frozen clock keeps the counts exact on a loaded machine
const from = (ip: string) => ({ "CF-IPCountry": "DE", "X-Forwarded-For": ip });
const junkSig = () => "0x" + [...crypto.getRandomValues(new Uint8Array(65))].map((b) => b.toString(16).padStart(2, "0")).join("");

test("RC3 a signature that is not 65 bytes and an oversized body are refused before any RPC read", async () => {
  const px = rpcProxy(ch.rpc);
  try {
    const r = relayer(ch, s, { rpcUrl: px.url, limits: DEFAULTS, now: frozen } as any);
    const u = newOwner(); const vault = await openDirect(ch, s, u);
    const before = px.calls.length;
    const long = await post(r, { kind: "revoke", args: { vault, deadline: "9999999999" }, sig: "0x" + "ab".repeat(66) }, from("203.0.113.1"));
    expect(long.status).toBe(400); expect(long.json.code).toBe("bad_args");
    const huge = await post(r, { kind: "revoke", args: { vault, deadline: "9999999999" }, sig: "0x" + "ab".repeat(500_000) }, from("203.0.113.1"));
    expect([400, 413]).toContain(huge.status); expect(huge.json.code).toBe("bad_args");
    expect(px.calls.length).toBe(before); // no getBlock, ownerOf or nonces for either
  } finally { px.stop(); }
});

test("RC3 junk exits from one client are cut off cheaply; another client's real withdraw is accepted and mined", async () => {
  const px = rpcProxy(ch.rpc);
  try {
    const r = relayer(ch, s, { rpcUrl: px.url, account: hw.account, limits: DEFAULTS, now: frozen } as any);
    const victim = newOwner(); const vault = await openDirect(ch, s, victim); await mint(ch, s.token, vault, 7n * CENT);
    const before = px.calls.length;
    const codes: number[] = [];
    for (let i = 0; i < 100; i++) codes.push((await post(r, { kind: "revoke", args: { vault, deadline: "9999999999" }, sig: junkSig() }, from("198.51.100.66"))).status);
    expect(codes.filter((c) => c === 429).length).toBe(40); // the client budget is 60 a minute
    expect(px.calls.length - before).toBeLessThanOrEqual(60 * 3); // at most 3 reads per request that got through
    const last = await post(r, { kind: "revoke", args: { vault, deadline: "9999999999" }, sig: junkSig() }, from("198.51.100.66"));
    expect(last.json.hint).toBe("self-submit");
    // junk signatures never spend the victim's own budget: their real withdraw on the SAME vault is accepted
    const w = await post(r, await signWithdraw(victim, s, vault, s.token, victim.address, 7n * CENT, await nonceOf(ch, s, victim.address), await deadline(ch)), from("192.0.2.10"));
    expect(w.status).toBe(202);
    await settle(r, [w.json.id]);
    expect(r.items.get(w.json.id)!.state).toBe("mined");
  } finally { px.stop(); }
});

test("RC3 a flood of opens from one client never uses up that client's exit budget", async () => {
  const r = relayer(ch, s, { account: hw.account, limits: DEFAULTS, now: frozen } as any);
  const ip = "2001:db8:1:2:aaaa::1";
  const codes: number[] = [];
  for (let i = 0; i < 30; i++) {
    const o = newOwner(); // a throwaway owner per open
    codes.push((await post(r, await signOpen(o, s, salt("o" + i), policy(o.address), 0n, await deadline(ch)), from(ip))).status);
  }
  expect(codes.filter((c) => c === 429).length).toBe(24); // 6 per minute per client
  // same /64, different host: still the same client for opens
  const o = newOwner();
  expect((await post(r, await signOpen(o, s, salt("z"), policy(o.address), 0n, await deadline(ch)), from("2001:db8:1:2:bbbb::9"))).status).toBe(429);
  // an exit from the same client still goes through
  const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, s.token, vault, 3n * CENT);
  const w = await post(r, await signWithdraw(u, s, vault, s.token, u.address, 3n * CENT, await nonceOf(ch, s, u.address), await deadline(ch)), from(ip));
  expect(w.status).toBe(202);
  await settle(r, [w.json.id]);
  expect(r.items.get(w.json.id)!.state).toBe("mined");
});

test("RC3 one owner cannot queue an unbounded chain of future-nonce exits", async () => {
  const r = relayer(ch, s, { limits: { ...DEFAULTS, exitPerIp: { perMin: 1e6, burst: 1e6 }, exitPerVault: { perMin: 1e6, burst: 1e6 } }, now: frozen } as any); // no signer: nothing is sent, all stays pending
  const u = newOwner(); const vault = await openDirect(ch, s, u);
  const n = await nonceOf(ch, s, u.address); const dl = await deadline(ch);
  const st: number[] = [];
  for (let j = 0n; j < 12n; j++) st.push((await post(r, await signRevoke(u, s, vault, n + j, dl), from("203.0.113.5"))).status);
  expect(st.slice(0, 8)).toEqual([202, 202, 202, 202, 202, 202, 202, 202]);
  expect(st.slice(8)).toEqual([429, 429, 429, 429]);
  const over = await post(r, await signRevoke(u, s, vault, n + 8n, dl), from("203.0.113.5"));
  expect(over.json.code).toBe("busy"); expect(over.json.hint).toBe("self-submit");
});

test("RC3 no-op exits are not paid for: a 0 withdraw and a revoke with no agent are refused", async () => {
  const r = relayer(ch, s, { account: hw.account, limits: DEFAULTS, now: frozen } as any);
  const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, s.token, vault, 5n * CENT);
  const n = await nonceOf(ch, s, u.address);
  const zero = await post(r, await signWithdraw(u, s, vault, s.token, u.address, 0n, n, await deadline(ch)), from("203.0.113.9"));
  expect(zero.status).toBe(400); expect(zero.json.code).toBe("bad_args");
  const v = await post(r, await signRevoke(u, s, vault, n, await deadline(ch)), from("203.0.113.9"));
  expect(v.status).toBe(202);
  await settle(r, [v.json.id]);
  expect(r.items.get(v.json.id)!.state).toBe("mined");
  const again = await post(r, await signRevoke(u, s, vault, n + 1n, await deadline(ch)), from("203.0.113.9"));
  expect(again.status).toBe(400); expect(again.json.code).toBe("bad_args");
  // a real withdraw from the same vault still works
  const w = await post(r, await signWithdraw(u, s, vault, s.token, u.address, 5n * CENT, n + 1n, await deadline(ch)), from("203.0.113.9"));
  expect(w.status).toBe(202);
});
