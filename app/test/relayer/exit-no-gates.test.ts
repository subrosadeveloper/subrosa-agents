// R3: no rate limit or queue cap, no allow-list, no mandate or kill-switch check, no fee ceiling and no
// runway refusal applies to withdraw or revoke. Every gate is set to "closed" at once and both exits still mine.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, policy, post, relayer, salt, settle, signOpen, signRevoke, signWithdraw, startAnvil, type Chain, type HotWallet, type Stack, CENT } from "./helpers";
import { EXIT_KINDS } from "../../src/relayer/calls";

let ch: Chain, s: Stack, hw: HotWallet;
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); await fund(ch, hw.account.address); });
afterAll(() => { ch?.kill(); hw?.cleanup(); });

test("R3 every gate closed: withdraw and revoke are accepted and mined; open is refused", async () => {
  const r = relayer(ch, s, {
    account: hw.account,
    openQueueMax: 0, // open lane "full"
    maxFeeWei: 1n, // fee far above the ceiling
  });
  const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, s.token, vault, 42n * CENT);
  const n = await nonceOf(ch, s, u.address);
  const hdr = { "X-Forwarded-For": "198.51.100.9" };
  const w = await post(r, await signWithdraw(u, s, vault, s.token, u.address, 42n * CENT, n, await deadline(ch)), hdr);
  const v = await post(r, await signRevoke(u, s, vault, n + 1n, await deadline(ch)), hdr);
  expect(w.status).toBe(202); expect(v.status).toBe(202);
  await settle(r, [w.json.id, v.json.id]);
  expect(r.items.get(w.json.id)!.state).toBe("mined");
  expect(r.items.get(v.json.id)!.state).toBe("mined");
  const pol = await ch.pub.readContract({ address: vault, abi: s.vaultAbi, functionName: "policy" }) as any[];
  expect(pol[0]).toBe("0x0000000000000000000000000000000000000000"); // agent revoked
  const o = newOwner();
  const op = await post(r, await signOpen(o, s, salt("x"), policy(o.address), 0n, await deadline(ch)), hdr);
  expect(op.status).toBe(503); expect(op.json.code).toBe("busy"); // the open lane is "full"
});

test("R3 exits are not in the open-only set", () => {
  expect([...EXIT_KINDS].sort()).toEqual(["revoke", "withdraw"]);
  const src = readFileSync(new URL("../../src/relayer/service.ts", import.meta.url), "utf8");
  expect(src).toMatch(/const OPENS: ReadonlySet<Kind> = new Set<Kind>\(\["open", "bind"\]\)/);
});
