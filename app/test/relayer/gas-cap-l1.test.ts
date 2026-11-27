// r2-relayer-L03: on an Arbitrum Orbit chain (Robinhood Chain 4663 / 46630) eth_estimateGas carries the chain's L1 data
// charge, 200k-600k gas per call on testnet on 2026-11-25. The per-kind caps bound the action's own execution gas; the
// L1 share is read from the NodeInterface precompile (gasEstimateL1Component) and left out of the cap check. Exits only
// get easier to relay: if the split cannot be read, an exit gets L1_FALLBACK_GAS of room on top of its cap. Opens stay
// bounded. The full estimate is still the gas limit sent and what the gas pools charge.
// The chain is mocked: anvil answers everything except eth_estimateGas and the NodeInterface read, which the proxy fakes.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { encodeAbiParameters, toHex, type Address } from "viem";
import { deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, policy, post, relayer, rpcProxy, salt, signOpen, signRevoke, signWithdraw, startAnvil, type Chain, type HotWallet, type Stack, CENT } from "./helpers";
import { GAS_CAPS, NODE_INTERFACE } from "../../src/relayer/service";

let ch: Chain, s: Stack, hw: HotWallet, px: ReturnType<typeof rpcProxy>;
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); await fund(ch, hw.account.address); px = rpcProxy(ch.rpc); });
afterAll(() => { px?.stop(); ch?.kill(); hw?.cleanup(); });

const reply = (body: any, result: unknown) => Response.json({ jsonrpc: "2.0", id: body.id, result });
const fail = (body: any) => Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32000, message: "upstream trouble" } });
const toNI = (body: any) => String(body.params?.[0]?.to ?? "").toLowerCase() === NODE_INTERFACE.toLowerCase();
/** A chain whose estimate is `exec + l1` and whose NodeInterface reports `l1` (or fails when l1 is "fail"). */
function orbit(exec: bigint, l1: bigint | "fail", baseFee = 10_000_000n, l1BaseFee = 800_269_237n) {
  px.setHook((m, body) => {
    if (m === "eth_estimateGas") return reply(body, toHex(exec + (l1 === "fail" ? 400_000n : l1)));
    if (m === "eth_call" && toNI(body)) {
      if (l1 === "fail") return fail(body);
      return reply(body, encodeAbiParameters([{ type: "uint64" }, { type: "uint256" }, { type: "uint256" }], [l1, baseFee, l1BaseFee]));
    }
    return undefined;
  });
}
const r = () => relayer(ch, s, { rpcUrl: px.url, account: hw.account });

test("a revoke with 120k execution + 400k L1 data is accepted (the cap bounds execution); the gas limit keeps the full estimate", async () => {
  const u = newOwner(); const vault = await openDirect(ch, s, u);
  orbit(120_000n, 400_000n);
  const rr = r();
  const res = await post(rr, await signRevoke(u, s, vault, await nonceOf(ch, s, u.address), await deadline(ch)));
  px.setHook(undefined);
  expect(res.json.code).toBeUndefined();
  expect(res.status).toBe(202);
  expect(rr.items.get(res.json.id)!.gas).toBe((520_000n * 12n) / 10n);
});

test("a withdraw like the testnet one (75k execution + 575k L1 data) is accepted", async () => {
  const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, s.token, vault, 10n * CENT);
  orbit(75_000n, 575_000n);
  const res = await post(r(), await signWithdraw(u, s, vault, s.token, u.address, 10n * CENT, await nonceOf(ch, s, u.address), await deadline(ch)));
  px.setHook(undefined);
  expect(res.json.code).toBeUndefined();
  expect(res.status).toBe(202);
});

test("a revoke whose own execution is over the cap is still refused too_costly, however small the L1 share", async () => {
  const u = newOwner(); const vault = await openDirect(ch, s, u);
  orbit(400_000n, 1_000n);
  const res = await post(r(), await signRevoke(u, s, vault, await nonceOf(ch, s, u.address), await deadline(ch)));
  px.setHook(undefined);
  expect(res.status).toBe(400); expect(res.json.code).toBe("too_costly"); expect(res.json.hint).toBe("self-submit");
});

test("an open with a huge execution estimate is still refused too_costly", async () => {
  const u = newOwner();
  orbit(5_000_000n, 300_000n);
  const res = await post(r(), await signOpen(u, s, salt("l1-open"), policy(u.address), await nonceOf(ch, s, u.address), await deadline(ch)));
  px.setHook(undefined);
  expect(res.status).toBe(400); expect(res.json.code).toBe("too_costly");
});

test("split unreadable: an exit gets the L1 fallback room (accepted), an open does not (refused)", async () => {
  const u = newOwner(); const vault = await openDirect(ch, s, u);
  orbit(120_000n, "fail"); // estimate 520k, no split
  const ok = await post(r(), await signRevoke(u, s, vault, await nonceOf(ch, s, u.address), await deadline(ch)));
  expect(ok.json.code).toBeUndefined();
  expect(ok.status).toBe(202);
  const o = newOwner();
  orbit(1_300_000n, "fail"); // estimate 1.7M: x1.2 is over the open cap, and opens get no fallback room
  const no = await post(r(), await signOpen(o, s, salt("l1-open-2"), policy(o.address), await nonceOf(ch, s, o.address), await deadline(ch)));
  px.setHook(undefined);
  expect(no.status).toBe(400); expect(no.json.code).toBe("too_costly");
});

test("a chain without a NodeInterface (plain EVM) counts no L1 share: the caps apply to the whole estimate", async () => {
  const u = newOwner(); const vault = await openDirect(ch, s, u);
  px.setHook((m, body) => (m === "eth_estimateGas" ? reply(body, toHex(520_000n)) : undefined)); // 0xC8 forwarded to anvil: no code
  const res = await post(r(), await signRevoke(u, s, vault, await nonceOf(ch, s, u.address), await deadline(ch)));
  px.setHook(undefined);
  expect(res.status).toBe(400); expect(res.json.code).toBe("too_costly");
});

// Elysium, read live 2026-11-27 (elysium-facts 1.4): NodeInterface.gasEstimateL1Component returns (0, 500050000, 0) on
// mainnet 99901 (AnyTrust: no L1 data gas) and (15, 100010000, 630291) on testnet 99801 (a small L1 component).
test("Elysium mainnet shape (99901, L1 = 0): the cap bounds the whole estimate; a revoke inside it goes, one over it does not", async () => {
  const u = newOwner(); const vault = await openDirect(ch, s, u);
  orbit(120_000n, 0n, 500_050_000n, 0n);
  const rr = r();
  const ok = await post(rr, await signRevoke(u, s, vault, await nonceOf(ch, s, u.address), await deadline(ch)));
  expect(ok.status).toBe(202);
  expect(rr.items.get(ok.json.id)!.gas).toBe((120_000n * 12n) / 10n);
  const u2 = newOwner(); const v2 = await openDirect(ch, s, u2);
  orbit(GAS_CAPS.revoke + 1n, 0n, 500_050_000n, 0n);
  const over = await post(r(), await signRevoke(u2, s, v2, await nonceOf(ch, s, u2.address), await deadline(ch)));
  px.setHook(undefined);
  expect(over.status).toBe(400); expect(over.json.code).toBe("too_costly");
});

test("Elysium testnet shape (99801, L1 > 0): the L1 share is left out of the cap and kept in the gas limit", async () => {
  const u = newOwner(); const vault = await openDirect(ch, s, u);
  orbit(120_000n, 15n, 100_010_000n, 630_291n); // execution inside the cap plus the live L1 share
  const rr = r();
  const ok = await post(rr, await signRevoke(u, s, vault, await nonceOf(ch, s, u.address), await deadline(ch)));
  expect(ok.status).toBe(202);
  expect(rr.items.get(ok.json.id)!.gas).toBe((120_015n * 12n) / 10n);
  const u2 = newOwner(); const v2 = await openDirect(ch, s, u2);
  orbit(GAS_CAPS.revoke + 1n, 15n, 100_010_000n, 630_291n); // execution alone over the cap: the L1 share does not save it
  const over = await post(r(), await signRevoke(u2, s, v2, await nonceOf(ch, s, u2.address), await deadline(ch)));
  px.setHook(undefined);
  expect(over.status).toBe(400); expect(over.json.code).toBe("too_costly");
});
