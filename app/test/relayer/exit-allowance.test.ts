// r3-r3_relayer-01: every vault has its own daily relayed-exit allowance (one revoke plus one withdraw per listed
// token); a revoke of a vault with a live agent is always relayed; the shared gas pool pays only for exits beyond a
// vault's allowance (never for dust or vault-to-vault moves) and for opens. A stranger flooding the relayer with
// dust-funded vaults can use up only their own allowances, never another owner's exit.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, post, relayer, salt, settle, signRevoke, signWithdraw, startAnvil, LOOSE, type Chain, type HotWallet, type Stack } from "./helpers";

let ch: Chain, s: Stack;
const wallets: HotWallet[] = [];
const hot = async () => { const h = newHotWallet(); wallets.push(h); await fund(ch, h.account.address); return h; };
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); });
afterAll(() => { ch?.kill(); for (const w of wallets) w.cleanup(); });
const UNIT = 1_000_000n; // one whole token (6 decimals)

test("r3-relayer-01 flood: 30 dust-funded owners send 1-wei vault-to-vault withdraws for an hour; a fresh owner's revoke and withdraw are still relayed", async () => {
  let t = 1_000_000_000;
  // Default gas budget (60M/hour, 600M/day); request budgets loose: the attacker has as many addresses as needed.
  const r = relayer(ch, s, { account: (await hot()).account, now: () => t, limits: { ...LOOSE, exitPendingPerOwner: 8 } });
  const syb: { o: ReturnType<typeof newOwner>; a: `0x${string}`; b: `0x${string}` }[] = [];
  for (let i = 0; i < 30; i++) {
    const o = newOwner();
    const a = await openDirect(ch, s, o, salt(`fa${i}`)); const b = await openDirect(ch, s, o, salt(`fb${i}`));
    await mint(ch, s.token, a, 100n);
    syb.push({ o, a, b });
  }
  let relayed = 0, selfSubmit = 0;
  for (let round = 0; round < 4; round++) { // four bursts, 20 minutes apart: one hour
    const ids: string[] = [];
    for (const { o, a, b } of syb) {
      const n = await nonceOf(ch, s, o.address);
      for (let k = 0n; k < 8n; k++) {
        const res = await post(r, await signWithdraw(o, s, a, s.token, b, 1n, n + k, await deadline(ch, 86_400)));
        if (res.status === 202) { relayed++; ids.push(res.json.id); continue; }
        // refused: never outright, and later nonces cannot be matched until this one is sent, so the burst ends here
        expect(res.json.hint).toBe("self-submit"); selfSubmit++;
        break;
      }
    }
    await settle(r, ids, 200);
    t += 20 * 60_000;
  }

  const u = newOwner(); const vault = await openDirect(ch, s, u, salt("fresh")); await mint(ch, s.token, vault, 50n * UNIT);
  const n = await nonceOf(ch, s, u.address);
  const rv = await post(r, await signRevoke(u, s, vault, n, await deadline(ch)));
  expect(rv.status).toBe(202); expect(rv.json.hint).toBeUndefined();
  const w = await post(r, await signWithdraw(u, s, vault, s.token, u.address, 50n * UNIT, n + 1n, await deadline(ch)));
  expect(w.status).toBe(202); expect(w.json.hint).toBeUndefined();
  await settle(r, [rv.json.id, w.json.id], 200);
  expect(r.items.get(rv.json.id)!.state).toBe("mined");
  expect(r.items.get(w.json.id)!.state).toBe("mined");
  // Each dust vault got its one allowed withdraw relayed; everything past it is the attacker's to send.
  expect(relayed).toBeLessThanOrEqual(30);
  expect(selfSubmit).toBeGreaterThan(0);
}, 240_000);

test("r3-relayer-01 a deferred exit is checked again at send time: a second revoke behind the first is never sent", async () => {
  const r = relayer(ch, s, { account: (await hot()).account });
  const u = newOwner(); const vault = await openDirect(ch, s, u, salt("twice"));
  const n = await nonceOf(ch, s, u.address);
  const first = await post(r, await signRevoke(u, s, vault, n, await deadline(ch)));
  const second = await post(r, await signRevoke(u, s, vault, n + 1n, await deadline(ch)));
  expect(first.status).toBe(202); expect(second.status).toBe(202);
  await settle(r, [first.json.id, second.json.id]);
  expect(r.items.get(first.json.id)!.state).toBe("mined");
  const it = r.items.get(second.json.id)!;
  expect(it.state).toBe("failed"); expect(it.code).toBe("bad_args"); expect(it.hashes.length).toBe(0); // no gas spent
  const st = await r.app.request(`/v1/relay/${second.json.id}`);
  expect((await st.json()).hint).toBe("self-submit");
});

test("r3-relayer-01 two signatures for one nonce: the second waits for the first and is never sent to revert", async () => {
  const r = relayer(ch, s, { account: (await hot()).account });
  const u = newOwner(); const vault = await openDirect(ch, s, u, salt("same")); await mint(ch, s.token, vault, 10n * UNIT);
  const n = await nonceOf(ch, s, u.address);
  const a = await post(r, await signWithdraw(u, s, vault, s.token, u.address, UNIT, n, await deadline(ch)));
  const b = await post(r, await signWithdraw(u, s, vault, s.token, u.address, UNIT, n, await deadline(ch, 7200)));
  expect(a.status).toBe(202); expect(b.status).toBe(202);
  await settle(r, [a.json.id, b.json.id]);
  expect(r.items.get(a.json.id)!.state).toBe("mined");
  expect(r.items.get(b.json.id)!.state).toBe("failed"); expect(r.items.get(b.json.id)!.hashes.length).toBe(0);
});
