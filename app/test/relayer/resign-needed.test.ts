// A deferred action (signed at the owner's next nonce while an earlier one is pending) is never sent once its
// predecessor has failed: it is marked failed with code resign_needed, no gas is spent on it, and the status route
// tells the user to sign again. While the predecessor is queued or sent, behaviour is unchanged.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { RESIGN_MESSAGE } from "../../src/relayer/service";
import { deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, policy, post, relayer, rpcProxy, salt, settle, signOpen, signBind, signWithdraw, startAnvil, type Chain, type HotWallet, type Stack, CENT } from "./helpers";

let ch: Chain, s: Stack;
const wallets: HotWallet[] = [];
const hot = async () => { const h = newHotWallet(); wallets.push(h); await fund(ch, h.account.address); return h; };
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); });
afterAll(() => { ch?.kill(); for (const w of wallets) w.cleanup(); });
const status = async (r: any, id: string) => (await r.app.fetch(new Request(`http://x/v1/relay/${id}`))).json();
const acct = ("0x" + "77".repeat(32)) as `0x${string}`;

test("resign_needed: open expires, the withdraw queued behind it is not sent", async () => {
  const hw = await hot();
  const r = relayer(ch, s, { account: hw.account });
  const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, s.token, vault, 10n * CENT);
  const n = await nonceOf(ch, s, u.address);
  const op = await post(r, await signOpen(u, s, salt("second"), policy(u.address), n, await deadline(ch, 30)));
  expect(op.status).toBe(202);
  const w = await post(r, await signWithdraw(u, s, vault, s.token, u.address, 10n * CENT, n + 1n, await deadline(ch)));
  expect(w.status).toBe(202);
  await ch.rpcReq("evm_increaseTime", [120]); await ch.rpcReq("evm_mine"); // the open's deadline passes
  await settle(r, [op.json.id, w.json.id]);
  expect(r.items.get(op.json.id)!.state).toBe("failed");
  expect(r.items.get(w.json.id)!.state).toBe("failed");
  expect(r.items.get(w.json.id)!.hashes.length).toBe(0);
  expect(await status(r, w.json.id)).toEqual({ state: "failed", code: "resign_needed", message: RESIGN_MESSAGE });
  expect(await ch.pub.getTransactionCount({ address: hw.account.address })).toBe(0);
});

test("resign_needed: a predecessor send_error does the same", async () => {
  const hw = await hot();
  const px = rpcProxy(ch.rpc);
  const r = relayer(ch, s, { account: hw.account, rpcUrl: px.url });
  const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, s.token, vault, 10n * CENT);
  const n = await nonceOf(ch, s, u.address);
  const va = await post(r, await signBind(u, s, vault, u.address, "0x000000000000000000000000000000000000beef", n, await deadline(ch)));
  const w = await post(r, await signWithdraw(u, s, vault, s.token, u.address, 10n * CENT, n + 1n, await deadline(ch)));
  // The node refuses the bytes for good at send time (a gas limit set too low is now re-estimated first, P-F-01).
  px.setHook((m, body) => m === "eth_sendRawTransaction" ? Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "transaction type not supported" } }) : undefined);
  try { await settle(r, [va.json.id, w.json.id]); } finally { px.stop(); }
  expect(r.items.get(va.json.id)!.code).toBe("send_error");
  expect(r.items.get(w.json.id)!.code).toBe("resign_needed");
  expect((await status(r, w.json.id)).message).toBe(RESIGN_MESSAGE);
  expect(await ch.pub.getTransactionCount({ address: hw.account.address })).toBe(0);
});

test("resign_needed: happy path unchanged, a deferred withdraw behind a live predecessor mines", async () => {
  const hw = await hot();
  const r = relayer(ch, s, { account: hw.account });
  const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, s.token, vault, 10n * CENT);
  const n = await nonceOf(ch, s, u.address);
  const va = await post(r, await signBind(u, s, vault, u.address, "0x000000000000000000000000000000000000beef", n, await deadline(ch)));
  const w = await post(r, await signWithdraw(u, s, vault, s.token, u.address, 10n * CENT, n + 1n, await deadline(ch)));
  await settle(r, [va.json.id, w.json.id]);
  expect(r.items.get(va.json.id)!.state).toBe("mined");
  expect(r.items.get(w.json.id)!.state).toBe("mined");
  const st = await status(r, w.json.id);
  expect(st.state).toBe("mined"); expect(st.code).toBeUndefined();
  expect(r.items.get(w.json.id)!.nonce).toBeGreaterThan(r.items.get(va.json.id)!.nonce!); // exits first still pulls the predecessor ahead
  expect(await nonceOf(ch, s, u.address)).toBe(n + 2n);
});
