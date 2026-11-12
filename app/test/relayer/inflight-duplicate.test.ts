// r2-r2_relayer-02: a duplicate POST that arrives while send() is awaiting the chain must not re-queue the item.
// The item is in flight (picked, not yet marked sent); it is not lost. Exactly one broadcast, final state mined.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, post, relayer, rpcProxy, settle, signWithdraw, startAnvil, type Chain, type HotWallet, type Stack, CENT } from "./helpers";

let ch: Chain, s: Stack, hw: HotWallet;
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); await fund(ch, hw.account.address); });
afterAll(() => { ch?.kill(); hw?.cleanup(); });

test("r2-relayer-02 a duplicate relay arriving mid-send: one broadcast, item ends mined, not sim_revert", async () => {
  const px = rpcProxy(ch.rpc);
  try {
    const r = relayer(ch, s, { account: hw.account, rpcUrl: px.url });
    const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, s.token, vault, 50n * CENT);
    const req = await signWithdraw(u, s, vault, s.token, u.address, 50n * CENT, await nonceOf(ch, s, u.address), await deadline(ch));
    const a = await post(r, req);
    expect(a.status).toBe(202);
    // Hold send()'s simulation until the duplicate POST has been answered.
    let release!: () => void; const gate = new Promise<void>((x) => { release = x; });
    let entered!: () => void; const inCall = new Promise<void>((x) => { entered = x; });
    let held = false;
    px.setHook(async (m) => { if (m === "eth_call" && !held) { held = true; entered(); await gate; } return undefined; });
    const p = r.pump();
    await inCall;
    const b = await post(r, req); // same body: same id
    expect(b.json.id).toBe(a.json.id);
    expect(r.lanes.exit.length).toBe(0); // not put back in line while in flight
    release();
    await p;
    px.setHook(undefined);
    await settle(r, [a.json.id]);
    const it = r.items.get(a.json.id)!;
    expect(it.code).toBeUndefined();
    expect(it.state).toBe("mined");
    expect(px.calls.filter((c) => c === "eth_sendRawTransaction").length).toBe(1);
    expect(await ch.pub.getTransactionCount({ address: hw.account.address })).toBe(1);
  } finally { px.stop(); }
});
