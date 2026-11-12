// R2: signer, deadline, nonce and simulation are checked before anything is sent; each failure returns its code and
// the relayer wallet's nonce does not move.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { deadline, deployStack, fund, newHotWallet, newOwner, nonceOf, openDirect, policy, post, relayer, salt, settle, signOpen, signRevoke, signWithdraw, startAnvil, type Chain, type HotWallet, type Stack, CENT } from "./helpers";

let ch: Chain, s: Stack, hw: HotWallet;
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); await fund(ch, hw.account.address); });
afterAll(() => { ch?.kill(); hw?.cleanup(); });

const sentNothing = async () => expect(await ch.pub.getTransactionCount({ address: hw.account.address })).toBe(0);

test("R2 wrong signer -> bad_sig, nothing sent", async () => {
  const r = relayer(ch, s, { account: hw.account });
  const o = newOwner(), other = newOwner();
  const req = await signOpen(other, s, salt("a"), policy(o.address), 0n, await deadline(ch));
  (req.args as any).owner = o.address; // signed by someone else
  const res = await post(r, req);
  expect(res.status).toBe(400); expect(res.json.code).toBe("bad_sig");
  await r.pump(); await sentNothing();
});

test("R2 deadline in the past -> expired", async () => {
  const r = relayer(ch, s, { account: hw.account });
  const o = newOwner();
  const req = await signOpen(o, s, salt("b"), policy(o.address), 0n, (await deadline(ch, 0)) - 1n);
  const res = await post(r, req);
  expect(res.json.code).toBe("expired");
  await sentNothing();
});

test("R2 nonce already used -> nonce_used", async () => {
  const r = relayer(ch, s, { account: hw.account });
  const o = newOwner();
  const vault = await openDirect(ch, s, o); // uses nonce 0
  const stale = await signRevoke(o, s, vault, 0n, await deadline(ch));
  const res = await post(r, stale);
  expect(res.json.code).toBe("nonce_used");
  // a future nonce (nothing pending for this owner) is not this owner's current action either
  const future = await signRevoke(o, s, vault, 5n, await deadline(ch));
  expect((await post(r, future)).json.code).toBe("bad_sig");
  await sentNothing();
});

test("R2 eth_call simulation reverts -> sim_revert", async () => {
  const r = relayer(ch, s, { account: hw.account });
  const o = newOwner();
  const vault = await openDirect(ch, s, o);
  // the vault holds no tokens: refused before simulation as moving nothing (r2-relayer-01), with the self-submit hint
  const req = await signWithdraw(o, s, vault, s.token, o.address, 5n * CENT, await nonceOf(ch, s, o.address), await deadline(ch));
  const res = await post(r, req);
  expect(res.status).toBe(400); expect(res.json.code).toBe("no_value"); expect(res.json.hint).toBe("self-submit");
  // opening the same salt twice: the vault exists, simulation reverts
  const again = await signOpen(o, s, salt("v1"), policy(o.address), await nonceOf(ch, s, o.address), await deadline(ch));
  expect((await post(r, again)).json.code).toBe("sim_revert");
  await sentNothing();
});

test("R2 malformed args and unknown keys -> bad_args; not a vault -> bad_args", async () => {
  const r = relayer(ch, s, { account: hw.account });
  expect((await post(r, { kind: "revoke", args: { vault: "0x12", deadline: "1" }, sig: "0x00" })).json.code).toBe("bad_args");
  expect((await post(r, { kind: "withdraw", args: { vault: s.factory, token: s.token, to: s.token, amount: "1", deadline: "9999999999", extra: 1 }, sig: "0x00" })).json.code).toBe("bad_args");
  expect((await post(r, { kind: "mint", args: {}, sig: "0x00" })).json.code).toBe("bad_args");
  expect((await post(r, { kind: "revoke", args: { vault: s.token, deadline: "9999999999" }, sig: "0x" + "11".repeat(65) })).json.code).toBe("bad_args");
  await sentNothing();
});

test("R2 a request that passes every check is queued and mined", async () => {
  const r = relayer(ch, s, { account: hw.account });
  const o = newOwner();
  const req = await signOpen(o, s, salt("ok"), policy(o.address), 0n, await deadline(ch));
  const res = await post(r, req);
  expect(res.status).toBe(202); expect(res.json.state).toBe("queued");
  await settle(r, [res.json.id]);
  expect(r.items.get(res.json.id)!.state).toBe("mined");
  expect(await nonceOf(ch, s, o.address)).toBe(1n);
});
