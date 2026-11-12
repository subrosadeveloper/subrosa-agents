// R3: withdraw and revoke go to their own lane, always drained before open and venueAccount. A full open queue, or
// opens held by the fee ceiling, never delays an exit.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, policy, post, relayer, salt, settle, signOpen, signVenue, signWithdraw, startAnvil, type Chain, type HotWallet, type Stack, CENT } from "./helpers";

let ch: Chain, s: Stack;
const wallets: HotWallet[] = [];
const hot = async () => { const h = newHotWallet(); wallets.push(h); await fund(ch, h.account.address); return h; };
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); });
afterAll(() => { ch?.kill(); for (const w of wallets) w.cleanup(); });

const balOf = async (t: `0x${string}`, a: `0x${string}`) => ch.pub.readContract({ address: t, abi: s.tokenAbi, functionName: "balanceOf", args: [a] }) as Promise<bigint>;

test("R3 a withdraw queued behind 30 opens is sent first (lowest relayer nonce)", async () => {
  const hw = await hot();
  const r = relayer(ch, s, { account: hw.account });
  const opens: string[] = [];
  for (let i = 0; i < 30; i++) {
    const o = newOwner();
    const res = await post(r, await signOpen(o, s, salt(`q${i}`), policy(o.address), 0n, await deadline(ch)));
    expect(res.status).toBe(202); opens.push(res.json.id);
  }
  const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, s.token, vault, 500n * CENT);
  const w = await post(r, await signWithdraw(u, s, vault, s.token, u.address, 500n * CENT, await nonceOf(ch, s, u.address), await deadline(ch)));
  expect(w.status).toBe(202);
  expect(r.lanes.open.length).toBe(30); expect(r.lanes.exit.length).toBe(1);
  await settle(r, [w.json.id, ...opens]);
  const wNonce = r.items.get(w.json.id)!.nonce!;
  for (const id of opens) expect(r.items.get(id)!.nonce!).toBeGreaterThan(wNonce);
  expect(wNonce).toBe(0);
  expect(r.items.get(w.json.id)!.state).toBe("mined");
  expect(await balOf(s.token, u.address)).toBe(500n * CENT);
});

test("R3 an exit arriving while opens are being sent jumps ahead of the remaining opens", async () => {
  const hw = await hot();
  const r = relayer(ch, s, { account: hw.account });
  const ids: string[] = [];
  for (let i = 0; i < 10; i++) {
    const o = newOwner();
    ids.push((await post(r, await signOpen(o, s, salt(`m${i}`), policy(o.address), 0n, await deadline(ch)))).json.id);
  }
  const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, s.token, vault, 7n * CENT);
  const req = await signWithdraw(u, s, vault, s.token, u.address, 7n * CENT, await nonceOf(ch, s, u.address), await deadline(ch));
  const p = r.pump(); // starts sending opens
  const w = await post(r, req); // arrives mid-pump
  await p; await settle(r, [w.json.id, ...ids]);
  const sentOpensBefore = ids.filter((id) => r.items.get(id)!.nonce! < r.items.get(w.json.id)!.nonce!).length;
  expect(sentOpensBefore).toBeLessThan(10); // not parked behind the whole open queue
  expect(r.items.get(w.json.id)!.state).toBe("mined");
});

test("R3 opens held by the fee ceiling do not hold the exit; a same-owner earlier action is pulled ahead with it", async () => {
  const hw = await hot();
  const r = relayer(ch, s, { account: hw.account, maxFeeWei: 1n }); // every open waits
  const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, s.token, vault, 9n * CENT);
  const n = await nonceOf(ch, s, u.address);
  const o = newOwner();
  const op = await post(r, await signOpen(o, s, salt("held"), policy(o.address), 0n, await deadline(ch)));
  const va = await post(r, await signVenue(u, s, vault, o.address, ("0x" + "ab".repeat(32)) as `0x${string}`, n, await deadline(ch)));
  expect(va.status).toBe(202);
  // the owner exits right after: signed at the next nonce while the venue change still waits
  const w = await post(r, await signWithdraw(u, s, vault, s.token, u.address, 9n * CENT, n + 1n, await deadline(ch)));
  expect(w.status).toBe(202);
  await settle(r, [w.json.id, va.json.id]);
  expect(r.items.get(w.json.id)!.state).toBe("mined");
  expect(r.items.get(va.json.id)!.state).toBe("mined"); // pulled forward so the exit's nonce lands
  expect(r.items.get(op.json.id)!.state).toBe("queued"); // the unrelated open still waits for the fee
  expect(await balOf(s.token, u.address)).toBe(9n * CENT);
});
