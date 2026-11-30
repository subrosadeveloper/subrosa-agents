// R3: no region check, no rate limit or queue cap, no allow-list, no mandate or kill-switch check, no fee ceiling and no
// runway refusal applies to withdraw or revoke. Every gate is set to "closed" at once and both exits still mine.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, policy, post, relayer, salt, settle, signOpen, signRevoke, signWithdraw, startAnvil, type Chain, type HotWallet, type Stack, CENT } from "./helpers";
import { EXIT_KINDS } from "../../src/relayer/calls";
import { regionMiddleware } from "../../src/region/index";

let ch: Chain, s: Stack, hw: HotWallet;
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); await fund(ch, hw.account.address); });
afterAll(() => { ch?.kill(); hw?.cleanup(); });

test("R3 every gate closed: withdraw and revoke are accepted and mined; open is refused", async () => {
  let lookups = 0;
  const r = relayer(ch, s, {
    account: hw.account,
    region: { mode: "db", trustedProxies: [], lookup: () => { lookups++; return "US"; } }, // closed country
    openQueueMax: 0, // open lane "full"
    maxFeeWei: 1n, // fee far above the ceiling
  });
  const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, s.token, vault, 42n * CENT);
  const n = await nonceOf(ch, s, u.address);
  const hdr = { "CF-IPCountry": "US", "X-Forwarded-For": "198.51.100.9" };
  const w = await post(r, await signWithdraw(u, s, vault, s.token, u.address, 42n * CENT, n, await deadline(ch)), hdr);
  const v = await post(r, await signRevoke(u, s, vault, n + 1n, await deadline(ch)), hdr);
  expect(w.status).toBe(202); expect(v.status).toBe(202);
  expect(lookups).toBe(0); // the region source was never consulted for an exit
  await settle(r, [w.json.id, v.json.id]);
  expect(r.items.get(w.json.id)!.state).toBe("mined");
  expect(r.items.get(v.json.id)!.state).toBe("mined");
  const pol = await ch.pub.readContract({ address: vault, abi: s.vaultAbi, functionName: "policy" }) as any[];
  expect(pol[0]).toBe("0x0000000000000000000000000000000000000000"); // agent revoked
  const o = newOwner();
  const op = await post(r, await signOpen(o, s, salt("x"), policy(o.address), 0n, await deadline(ch)), hdr);
  expect(op.status).toBe(403); expect(lookups).toBe(1);
});

test("R3 exits are not in the gated set, and the region gate cannot be mounted on an exit scope", () => {
  expect([...EXIT_KINDS].sort()).toEqual(["revoke", "withdraw"]);
  const src = readFileSync(new URL("../../src/relayer/service.ts", import.meta.url), "utf8");
  expect(src).toMatch(/const GATED: ReadonlySet<Kind> = new Set<Kind>\(\["open", "bind", "venueAccount"\]\)/);
  expect(() => regionMiddleware("withdraw" as any)).toThrow();
  expect(() => regionMiddleware("revoke" as any)).toThrow();
});
