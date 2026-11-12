// R8: at runway 0 (empty hot wallet) exits are still accepted: 202 queued with hint "self-submit" and the guide;
// an exit is never refused. Opens are refused until a top-up. After the top-up the queued exits mine.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, policy, post, relayer, salt, settle, signOpen, signRevoke, signWithdraw, startAnvil, type Chain, type HotWallet, type Stack, CENT } from "./helpers";

let ch: Chain, s: Stack, hw: HotWallet;
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); });
afterAll(() => { ch?.kill(); hw?.cleanup(); });

test("R8 empty wallet: withdraw and revoke 202 queued + self-submit hint; open 503; top-up mines the exits", async () => {
  const r = relayer(ch, s, { account: hw.account, guideUrl: "docs/EXIT.md" });
  expect((await r.metrics())).toContain("relayer_runway_days 0");
  const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, s.token, vault, 77n * CENT);
  const n = await nonceOf(ch, s, u.address);
  const w = await post(r, await signWithdraw(u, s, vault, s.token, u.address, 77n * CENT, n, await deadline(ch)));
  expect(w.status).toBe(202);
  expect(w.json).toMatchObject({ state: "queued", hint: "self-submit", guide: "docs/EXIT.md" });
  const v = await post(r, await signRevoke(u, s, vault, n + 1n, await deadline(ch)));
  expect(v.status).toBe(202); expect(v.json.hint).toBe("self-submit");
  const o = newOwner();
  const op = await post(r, await signOpen(o, s, salt("e"), policy(o.address), 0n, await deadline(ch)));
  expect(op.status).toBe(503); expect(op.json.code).toBe("runway_empty");
  await r.pump(); // cannot pay: stays queued, not dropped
  expect(r.items.get(w.json.id)!.state).toBe("queued");
  expect(r.lanes.exit.length).toBe(2);
  await fund(ch, hw.account.address);
  await settle(r, [w.json.id, v.json.id]);
  expect(r.items.get(w.json.id)!.state).toBe("mined");
  expect(r.items.get(v.json.id)!.state).toBe("mined");
});

test("R8 no signer mounted: exits are still accepted with the self-submit hint", async () => {
  const r = relayer(ch, s, {});
  const u = newOwner(); const vault = await openDirect(ch, s, u, salt("ns"));
  const res = await post(r, await signRevoke(u, s, vault, await nonceOf(ch, s, u.address), await deadline(ch)));
  expect(res.status).toBe(202); expect(res.json.hint).toBe("self-submit");
});
