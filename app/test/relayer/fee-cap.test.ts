// R9: above MAX_FEE_GWEI opens wait (automatically resumed when fees fall); exits still go at the market fee.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { parseGwei, toHex } from "viem";
import { deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, policy, post, relayer, salt, settle, signOpen, signWithdraw, startAnvil, type Chain, type HotWallet, type Stack, CENT } from "./helpers";

let ch: Chain, s: Stack, hw: HotWallet;
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); await fund(ch, hw.account.address, 10n ** 21n); });
afterAll(() => { ch?.kill(); hw?.cleanup(); });

const setBase = async (gwei: string) => { await ch.rpcReq("anvil_setNextBlockBaseFeePerGas", [toHex(parseGwei(gwei))]); await ch.rpcReq("evm_mine"); };

test("R9 fees above the ceiling: open waits, withdraw mines at market; fees fall: open goes", async () => {
  const r = relayer(ch, s, { account: hw.account, maxFeeWei: parseGwei("5") });
  const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, s.token, vault, 5n * CENT);
  await setBase("50");
  const fees = await ch.pub.estimateFeesPerGas();
  expect(fees.maxFeePerGas).toBeGreaterThan(parseGwei("5"));
  const o = newOwner();
  const op = await post(r, await signOpen(o, s, salt("fee"), policy(o.address), 0n, await deadline(ch)));
  const w = await post(r, await signWithdraw(u, s, vault, s.token, u.address, 5n * CENT, await nonceOf(ch, s, u.address), await deadline(ch)));
  await settle(r, [w.json.id], 10);
  expect(r.items.get(w.json.id)!.state).toBe("mined");
  expect(r.items.get(w.json.id)!.fees!.maxFeePerGas).toBeGreaterThan(parseGwei("5")); // paid the market
  expect(r.items.get(op.json.id)!.state).toBe("queued");
  await r.pump();
  expect(r.items.get(op.json.id)!.state).toBe("queued");
  // fees fall below the ceiling: the open resumes on its own
  for (let i = 0; i < 40 && (await ch.pub.estimateFeesPerGas()).maxFeePerGas! > parseGwei("5"); i++) await setBase("0.5");
  await settle(r, [op.json.id]);
  expect(r.items.get(op.json.id)!.state).toBe("mined");
});
