// R6: the same signed request twice returns the same id and sends one tx; a replay of a mined signature is refused.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { deadline, deployStack, fund, newHotWallet, newOwner, policy, post, relayer, salt, settle, signOpen, startAnvil, type Chain, type HotWallet, type Stack } from "./helpers";

let ch: Chain, s: Stack, hw: HotWallet;
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); await fund(ch, hw.account.address); });
afterAll(() => { ch?.kill(); hw?.cleanup(); });

test("R6 twice in a row and twice at once: one id, one tx", async () => {
  const r = relayer(ch, s, { account: hw.account });
  const o = newOwner();
  const req = await signOpen(o, s, salt("idem"), policy(o.address), 0n, await deadline(ch));
  const a = await post(r, req), b = await post(r, req);
  expect(a.status).toBe(202); expect(b.status).toBe(202); expect(b.json.id).toBe(a.json.id);
  const o2 = newOwner();
  const req2 = await signOpen(o2, s, salt("idem2"), policy(o2.address), 0n, await deadline(ch));
  const [c, d] = await Promise.all([post(r, req2), post(r, req2)]);
  expect(c.json.id).toBe(d.json.id);
  await settle(r, [a.json.id, c.json.id]);
  expect(r.items.size).toBe(2);
  expect(await ch.pub.getTransactionCount({ address: hw.account.address })).toBe(2);
  const again = await post(r, req);
  expect(again.json.id).toBe(a.json.id); expect(again.json.state).toBe("mined");
});

test("R6 replay of a mined signature on a fresh relayer is refused nonce_used, nothing sent", async () => {
  const r = relayer(ch, s, { account: hw.account });
  const o = newOwner();
  const req = await signOpen(o, s, salt("replay"), policy(o.address), 0n, await deadline(ch));
  const a = await post(r, req); await settle(r, [a.json.id]);
  const before = await ch.pub.getTransactionCount({ address: hw.account.address });
  const fresh = relayer(ch, s, { account: hw.account });
  const res = await post(fresh, req);
  expect(res.status).toBe(400); expect(res.json.code).toBe("nonce_used");
  await fresh.pump();
  expect(await ch.pub.getTransactionCount({ address: hw.account.address })).toBe(before);
});
