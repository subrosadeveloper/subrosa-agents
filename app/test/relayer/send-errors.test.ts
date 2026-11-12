// RC7 (r1-relayer-04): RPC trouble on the send path never loses an exit or fails it for good, an ambiguous broadcast
// is tracked by its hash (its nonce is never handed out again), and the nonce manager re-reads the chain instead of
// getting stuck. Faults are injected by a JSON-RPC proxy in front of anvil.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createWalletClient, http } from "viem";
import { deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, post, relayer, rpcProxy, settle, signWithdraw, startAnvil, type Chain, type HotWallet, type Stack, CENT } from "./helpers";

let ch: Chain, s: Stack, hw: HotWallet;
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); await fund(ch, hw.account.address); });
afterAll(() => { ch?.kill(); hw?.cleanup(); });

const down = () => new Response("upstream down", { status: 503 });
async function exitReq() {
  const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, s.token, vault, 11n * CENT);
  return signWithdraw(u, s, vault, s.token, u.address, 11n * CENT, await nonceOf(ch, s, u.address), await deadline(ch));
}

test("RC7 a fee-estimate outage while an exit is at the head does not orphan it: it stays in line and mines", async () => {
  const px = rpcProxy(ch.rpc);
  try {
    const r = relayer(ch, s, { rpcUrl: px.url, account: hw.account });
    const w = await post(r, await exitReq());
    expect(w.status).toBe(202);
    px.setHook((m) => (["eth_maxPriorityFeePerGas", "eth_feeHistory", "eth_gasPrice", "eth_getBlockByNumber"].includes(m) ? down() : undefined));
    await r.pump().catch(() => {});
    expect(r.items.get(w.json.id)!.state).toBe("queued");
    expect(r.lanes.exit.map((i: any) => i.id)).toContain(w.json.id);
    px.setHook(undefined);
    await settle(r, [w.json.id], 100);
    expect(r.items.get(w.json.id)!.state).toBe("mined");
  } finally { px.stop(); }
});

test("RC7 a transport error on the pre-send simulation is retried, not recorded as a revert", async () => {
  const px = rpcProxy(ch.rpc);
  try {
    const r = relayer(ch, s, { rpcUrl: px.url, account: hw.account });
    const w = await post(r, await exitReq());
    px.setHook((m) => (m === "eth_call" ? down() : undefined));
    await r.pump().catch(() => {});
    expect(r.items.get(w.json.id)!.state).toBe("queued");
    px.setHook(undefined);
    await settle(r, [w.json.id], 100);
    expect(r.items.get(w.json.id)!.state).toBe("mined");
  } finally { px.stop(); }
});

test("RC7 a broadcast that reached the node but answered 502 is tracked by hash; the next exit gets a fresh nonce; both mine", async () => {
  const px = rpcProxy(ch.rpc);
  try {
    const r = relayer(ch, s, { rpcUrl: px.url, account: hw.account });
    const a = await post(r, await exitReq()), b = await post(r, await exitReq());
    let first = true;
    px.setHook((m) => {
      if (m !== "eth_sendRawTransaction" || !first) return undefined;
      first = false;
      return { after: new Response("bad gateway", { status: 502 }) }; // forwarded to the node, then a 502
    });
    const sent0 = await ch.pub.getTransactionCount({ address: hw.account.address });
    await settle(r, [a.json.id, b.json.id], 100);
    expect(r.items.get(a.json.id)!.state).toBe("mined");
    expect(r.items.get(b.json.id)!.state).toBe("mined");
    expect(await ch.pub.getTransactionCount({ address: hw.account.address })).toBe(sent0 + 2);
  } finally { px.stop(); }
});

test("RC7 a hot-wallet nonce used outside the relayer never wedges it: later exits still mine", async () => {
  const r = relayer(ch, s, { account: hw.account });
  const a = await post(r, await exitReq());
  await settle(r, [a.json.id]);
  expect(r.items.get(a.json.id)!.state).toBe("mined");
  // the operator (or a second process) uses the hot wallet's next nonce directly
  const w = createWalletClient({ transport: http(ch.rpc), account: hw.account, chain: null as any });
  await ch.pub.waitForTransactionReceipt({ hash: await w.sendTransaction({ to: hw.account.address, value: 0n, account: hw.account, chain: null, gas: 21_000n, chainId: 31337 } as any) });
  const b = await post(r, await exitReq()), c = await post(r, await exitReq());
  await settle(r, [b.json.id, c.json.id], 100);
  expect(r.items.get(b.json.id)!.state).toBe("mined");
  expect(r.items.get(c.json.id)!.state).toBe("mined");
});
