// r2-r2_relayer-01: the relayer pays only for exits that move value now, serves the exit lane round-robin per owner,
// and stops paying past one global relayed-gas budget per hour and per day. Past it an exit is answered with the
// self-submit hint (the same signature works on chain from any address); it is never refused outright.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, policy, post, relayer, salt, settle, signOpen, signRevoke, signWithdraw, startAnvil, LOOSE, type Chain, type HotWallet, type Stack, CENT } from "./helpers";

let ch: Chain, s: Stack;
const wallets: HotWallet[] = [];
const hot = async () => { const h = newHotWallet(); wallets.push(h); await fund(ch, h.account.address); return h; };
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); });
afterAll(() => { ch?.kill(); for (const w of wallets) w.cleanup(); });
const MAX = 2n ** 256n - 1n;
const UNIT = 1_000_000n; // one whole token (6 decimals); smaller moves past a vault's allowance are dust

test("r2-relayer-01 30 sybil vaults sending MAX-on-empty withdraws do not delay an honest exit queued after them", async () => {
  const hw = await hot();
  const r = relayer(ch, s, { account: hw.account });
  for (let i = 0; i < 30; i++) {
    const o = newOwner(); const v = await openDirect(ch, s, o, salt(`syb${i}`));
    const res = await post(r, await signWithdraw(o, s, v, s.token, o.address, MAX, await nonceOf(ch, s, o.address), await deadline(ch)));
    expect(res.status).toBe(400); // moves nothing: the relayer does not pay for it
    expect(res.json.hint).toBe("self-submit"); // never refused outright: the owner may still send it
  }
  const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, s.token, vault, 500n * CENT);
  const w = await post(r, await signWithdraw(u, s, vault, s.token, u.address, MAX, await nonceOf(ch, s, u.address), await deadline(ch)));
  expect(w.status).toBe(202);
  expect(r.lanes.exit.length).toBe(1);
  await settle(r, [w.json.id]);
  expect(r.items.get(w.json.id)!.nonce).toBe(0);
  expect(r.items.get(w.json.id)!.state).toBe("mined");
});

test("r2-relayer-01 no-op withdraws are refused with the hint: to == vault, amount above balance, pending withdraws counted", async () => {
  const r = relayer(ch, s, { account: (await hot()).account });
  const u = newOwner(); const vault = await openDirect(ch, s, u, salt("noop")); await mint(ch, s.token, vault, 10n * CENT);
  const n = await nonceOf(ch, s, u.address);
  const self = await post(r, await signWithdraw(u, s, vault, s.token, vault, 1n * CENT, n, await deadline(ch)));
  expect(self.status).toBe(400); expect(self.json.hint).toBe("self-submit");
  const over = await post(r, await signWithdraw(u, s, vault, s.token, u.address, 11n * CENT, n, await deadline(ch)));
  expect(over.status).toBe(400); expect(over.json.hint).toBe("self-submit");
  const ok = await post(r, await signWithdraw(u, s, vault, s.token, u.address, 10n * CENT, n, await deadline(ch)));
  expect(ok.status).toBe(202);
  // queued behind the first: the vault will hold nothing once it lands
  const after = await post(r, await signWithdraw(u, s, vault, s.token, u.address, MAX, n + 1n, await deadline(ch)));
  expect(after.status).toBe(400); expect(after.json.hint).toBe("self-submit");
});

test("r2-relayer-01 exit lane is round-robin per owner: one owner's 8 queued exits do not sit in front of another's", async () => {
  const r = relayer(ch, s, { account: (await hot()).account });
  const a = newOwner(); const va = await openDirect(ch, s, a, salt("rr")); await mint(ch, s.token, va, 8n * UNIT);
  const n = await nonceOf(ch, s, a.address);
  const ids: string[] = [];
  for (let i = 0n; i < 8n; i++) {
    const res = await post(r, await signWithdraw(a, s, va, s.token, a.address, UNIT, n + i, await deadline(ch)));
    expect(res.status).toBe(202); ids.push(res.json.id);
  }
  const u = newOwner(); const vu = await openDirect(ch, s, u, salt("rr")); await mint(ch, s.token, vu, 3n * CENT);
  const w = await post(r, await signWithdraw(u, s, vu, s.token, u.address, 3n * CENT, await nonceOf(ch, s, u.address), await deadline(ch)));
  expect(w.status).toBe(202);
  await settle(r, [w.json.id, ...ids]);
  expect(r.items.get(w.json.id)!.state).toBe("mined");
  expect(r.items.get(w.json.id)!.nonce!).toBeLessThanOrEqual(1);
  for (const id of ids) expect(r.items.get(id)!.state).toBe("mined");
});

test("r3-relayer-01 shared gas pool: pays only past a vault's allowance; past it exits get the self-submit hint, opens stop at half, it refills with time", async () => {
  let t = 1_000_000;
  const hw = await hot();
  // About two withdraws an hour from the pool; opens may use only half of it.
  const r = relayer(ch, s, { account: hw.account, now: () => t, limits: { ...LOOSE, gasPerHour: 250_000, gasPerDay: 10_000_000 } });
  const u = newOwner(); const vault = await openDirect(ch, s, u, salt("budget")); await mint(ch, s.token, vault, 100n * UNIT);
  const w = async (amount = UNIT) => post(r, await signWithdraw(u, s, vault, s.token, u.address, amount, await nonceOf(ch, s, u.address), await deadline(ch)));
  for (let i = 0; i < 3; i++) { // the vault's own allowance, then two from the pool
    const res = await w();
    expect(res.status).toBe(202); expect(res.json.hint).toBeUndefined();
    await settle(r, [res.json.id]);
  }
  const over = await w();
  expect(over.status).toBe(429); expect(over.json.hint).toBe("self-submit"); expect(over.json.guide).toBeTruthy();
  const o = newOwner();
  const op = await post(r, await signOpen(o, s, salt("b-open"), policy(o.address), 0n, await deadline(ch)));
  expect(op.status).toBe(503); expect(op.json.hint).toBeUndefined();
  // stopping a live agent is never charged to the pool: relayed even now
  const rv = await post(r, await signRevoke(u, s, vault, await nonceOf(ch, s, u.address), await deadline(ch)));
  expect(rv.status).toBe(202); expect(rv.json.hint).toBeUndefined();
  await settle(r, [rv.json.id]);
  t += 3_600_001; // an hour later the hourly pool is free again
  const again = await w();
  expect(again.status).toBe(202);
  await settle(r, [again.json.id]);
  // dust past the allowance is never paid from the pool, even with room in it
  const dust = await w(1n);
  // DR-1: answered for this step only ("dust", 400), never "busy", so the web exit keeps relaying other vaults
  expect(dust.status).toBe(400); expect(dust.json.code).toBe("dust"); expect(dust.json.hint).toBe("self-submit"); expect(dust.json.guide).toBeTruthy();
  t += 86_400_000; // a new day: the vault's allowance is back, but dust never uses it (ER-2)
  const next = await w(1n);
  expect(next.status).toBe(400); expect(next.json.code).toBe("dust"); expect(next.json.hint).toBe("self-submit");
  const whole = await w();
  expect(whole.status).toBe(202);
});
