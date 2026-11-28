// R5: relayer-wallet nonces are sequential, survive a restart (read from the pending count), a stuck tx is replaced
// after 60 s with +12.5% fees and the SAME calldata, and no nonce ever carries two different calls.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { NonceManager, REPLACE_AFTER_MS, bumpFee } from "../../src/relayer/nonce";
import { CENT, deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, policy, post, relayer, salt, settle, signOpen, signWithdraw, startAnvil, type Chain, type HotWallet, type Stack } from "./helpers";

let ch: Chain, s: Stack;
const wallets: HotWallet[] = [];
const hot = async () => { const h = newHotWallet(); wallets.push(h); await fund(ch, h.account.address); return h; };
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); });
afterAll(() => { ch?.kill(); for (const w of wallets) w.cleanup(); });
const openReq = async (tag: string) => { const o = newOwner(); return signOpen(o, s, salt(tag), policy(o.address), 0n, await deadline(ch)); };

test("R5 nonces are sequential with no gaps", async () => {
  const hw = await hot();
  const r = relayer(ch, s, { account: hw.account });
  const ids: string[] = [];
  for (let i = 0; i < 8; i++) ids.push((await post(r, await openReq(`seq${i}`))).json.id);
  await settle(r, ids);
  expect(ids.map((id) => r.items.get(id)!.nonce)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  expect(ids.every((id) => r.items.get(id)!.state === "mined")).toBe(true);
});

test("R5 a restarted relayer continues from the pending nonce", async () => {
  const hw = await hot();
  await ch.rpcReq("evm_setAutomine", [false]);
  try {
    const a = relayer(ch, s, { account: hw.account });
    const x = (await post(a, await openReq("ra"))).json.id, y = (await post(a, await openReq("rb"))).json.id;
    await a.pump();
    expect([a.items.get(x)!.nonce, a.items.get(y)!.nonce]).toEqual([0, 1]);
    const b = relayer(ch, s, { account: hw.account }); // restart: fresh process state, same wallet
    const z = (await post(b, await openReq("rc"))).json.id;
    await b.pump();
    expect(b.items.get(z)!.nonce).toBe(2);
    await ch.rpcReq("evm_mine");
    await a.track(); await b.track();
    expect([a.items.get(x)!.state, a.items.get(y)!.state, b.items.get(z)!.state]).toEqual(["mined", "mined", "mined"]);
  } finally { await ch.rpcReq("evm_setAutomine", [true]); }
});

test("R5 a tx stuck REPLACE_AFTER_MS (15 s, about 100 Elysium blocks) is replaced with +12.5% fees, same nonce, same calldata; only one mines", async () => {
  const hw = await hot();
  let t = 1_000_000;
  await ch.rpcReq("evm_setAutomine", [false]);
  try {
    const r = relayer(ch, s, { account: hw.account, now: () => t });
    const id = (await post(r, await openReq("stuck"))).json.id;
    await r.pump();
    const it = r.items.get(id)!;
    const f0 = it.fees!;
    expect(REPLACE_AFTER_MS).toBe(15_000);
    t += REPLACE_AFTER_MS - 1_000; await r.track();
    expect(it.hashes.length).toBe(1); // not yet
    t += 1_000; await r.track();
    expect(it.hashes.length).toBe(2);
    expect(it.fees!.maxFeePerGas * 1000n).toBeGreaterThanOrEqual(f0.maxFeePerGas * 1125n);
    expect(it.fees!.maxPriorityFeePerGas * 1000n).toBeGreaterThanOrEqual(f0.maxPriorityFeePerGas * 1125n);
    const tx1 = await ch.pub.getTransaction({ hash: it.hashes[1] });
    expect(tx1.nonce).toBe(it.nonce); expect(tx1.input).toBe(it.data);
    await ch.rpcReq("evm_mine"); await r.track();
    expect(it.state).toBe("mined"); expect(it.txHash).toBe(it.hashes[1]);
    expect(await ch.pub.getTransactionCount({ address: hw.account.address })).toBe(1);
  } finally { await ch.rpcReq("evm_setAutomine", [true]); }
});

test("R5 a nonce bound to one call refuses a different call; release only gives back an unbroadcast tail", async () => {
  const nm = new NonceManager(async () => 5);
  expect(await nm.take("a")).toBe(5);
  expect(() => nm.bind(5, "b")).toThrow(/already bound/);
  nm.bind(5, "a"); // the same call (replacement) is fine
  expect(await nm.take("b")).toBe(6);
  nm.release(5, "a"); // not the tail: ignored
  expect(nm.peek()).toBe(7);
  nm.release(6, "b");
  expect(nm.peek()).toBe(6);
  expect(bumpFee(800n)).toBe(901n);
});

test("P-F-I2 a stuck open is not bumped past the fee ceiling; a stuck exit under the same ceiling still is", async () => {
  const hw = await hot();
  let t = 2_000_000;
  const u = newOwner(); const vault = await openDirect(ch, s, u, salt("bump-exit")); await mint(ch, s.token, vault, 10n * CENT);
  await ch.rpcReq("evm_setAutomine", [false]);
  try {
    // no block is mined until the end, so the send reads this same fee
    const f0 = await ch.pub.estimateFeesPerGas();
    const ceiling = (f0.maxFeePerGas! * 110n) / 100n; // the open is sent under it; one +12.5% bump would pass it
    const r = relayer(ch, s, { account: hw.account, now: () => t, maxFeeWei: ceiling });
    const o = (await post(r, await openReq("bump-open"))).json.id;
    const w = (await post(r, await signWithdraw(u, s, vault, s.token, u.address, 10n * CENT, await nonceOf(ch, s, u.address), await deadline(ch)))).json.id;
    await r.pump();
    const io = r.items.get(o)!, iw = r.items.get(w)!;
    expect([io.state, iw.state]).toEqual(["sent", "sent"]);
    t += REPLACE_AFTER_MS; await r.track();
    expect(io.hashes.length).toBe(1);
    expect(iw.hashes.length).toBe(2);
    await ch.rpcReq("evm_mine"); await r.track();
    expect([io.state, iw.state]).toEqual(["mined", "mined"]);
  } finally { await ch.rpcReq("evm_setAutomine", [true]); }
});
