// P-F-01 (port review r1, from the reviewer PoC): the gas limit of a queued, non-deferred exit is fixed at request time (execution + the
// L1 data share x1.2) and never re-estimated at send time. If the chain's L1 share rises by more than the 20% margin
// while the exit waits (no_funds, backoff, backlog; an AnyTrust DAC fallback moves it from 0 to full calldata at once),
// a Nitro node refuses the bytes ("intrinsic gas too low") and the relayer fails the exit for good (send_error).
// Expected SAFE behaviour: the exit is re-estimated (or retried) and still mines. This test asserts the safe behaviour,
// so it FAILS on c1cb210. The control (no L1 change) passes.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { encodeAbiParameters, parseTransaction, toHex } from "viem";
import { deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, post, relayer, rpcProxy, settle, signWithdraw, startAnvil, type Chain, type HotWallet, type Stack, CENT } from "./helpers";
import { NODE_INTERFACE } from "../../src/relayer/service";

let ch: Chain, s: Stack, hw: HotWallet, px: ReturnType<typeof rpcProxy>;
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); await fund(ch, hw.account.address); px = rpcProxy(ch.rpc); });
afterAll(() => { px?.stop(); ch?.kill(); hw?.cleanup(); });

const reply = (body: any, result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
const toNI = (body: any) => String(body.params?.[0]?.to ?? "").toLowerCase() === NODE_INTERFACE.toLowerCase();
const EXEC = 75_000n;
/** An Orbit-like node: estimate = exec + l1, NodeInterface reports l1, and a tx whose gas limit is below exec + l1 is
 *  refused at submission like Nitro does (the L1 poster charge is taken up front). */
function orbit(l1: bigint) {
  px.setHook((m, body) => {
    if (m === "eth_estimateGas") return reply(body, toHex(EXEC + l1));
    if (m === "eth_call" && toNI(body)) return reply(body, encodeAbiParameters([{ type: "uint64" }, { type: "uint256" }, { type: "uint256" }], [l1, 100_010_000n, 630_291n]));
    if (m === "eth_sendRawTransaction") {
      const tx = parseTransaction(body.params[0]);
      if (tx.gas! < EXEC + l1) return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "intrinsic gas too low" } });
    }
    return undefined;
  });
}
async function queuedExit(r: any) {
  const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, s.token, vault, 10n * CENT);
  const res = await post(r, await signWithdraw(u, s, vault, s.token, u.address, 10n * CENT, await nonceOf(ch, s, u.address), await deadline(ch)));
  expect(res.status).toBe(202);
  return res.json.id as string;
}

test("control: L1 share unchanged between request and send, the exit mines", async () => {
  orbit(200_000n);
  const r = relayer(ch, s, { rpcUrl: px.url, account: hw.account });
  const id = await queuedExit(r);
  await settle(r, [id], 100);
  expect(r.items.get(id)!.state).toBe("mined");
});

test("P-F-01: L1 share rises 50% while the exit waits; the exit must still mine (fails on c1cb210: send_error)", async () => {
  orbit(200_000n);
  const r = relayer(ch, s, { rpcUrl: px.url, account: hw.account });
  const id = await queuedExit(r); // gas limit fixed at (75k + 200k) x 1.2 = 330k
  orbit(300_000n); // L1 prices move (or the DAC falls back to calldata): the same call now needs 375k
  await settle(r, [id], 100).catch(() => {});
  const it = r.items.get(id)!;
  console.log(`P-F-01 result: state=${it.state} code=${it.code ?? "-"} gas=${it.gas}`);
  px.setHook(undefined);
  expect(it.state).toBe("mined");
});

test("P-F-01: a node that answers 'intrinsic gas too low' once gets a fresh estimate and one retry; the exit mines", async () => {
  orbit(200_000n);
  const r = relayer(ch, s, { rpcUrl: px.url, account: hw.account });
  const id = await queuedExit(r);
  let refused = 0;
  px.setHook((m, body) => {
    if (m === "eth_sendRawTransaction" && refused++ === 0) return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "intrinsic gas too low" } });
    return undefined;
  });
  await settle(r, [id], 100).catch(() => {});
  px.setHook(undefined);
  expect(refused).toBeGreaterThanOrEqual(2);
  expect(r.items.get(id)!.state).toBe("mined");
});

test("P-F-01: a second 'intrinsic gas too low' is a verdict (send_error), not an endless retry", async () => {
  const r = relayer(ch, s, { rpcUrl: px.url, account: hw.account });
  const id = await queuedExit(r);
  px.setHook((m, body) => m === "eth_sendRawTransaction" ? Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "intrinsic gas too low" } }) : undefined);
  await settle(r, [id], 100).catch(() => {});
  px.setHook(undefined);
  expect(r.items.get(id)!.code).toBe("send_error");
});
