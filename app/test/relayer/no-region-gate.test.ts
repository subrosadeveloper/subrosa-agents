// D67 (was R4): no country is blocked. Open, bind, withdraw and revoke are accepted whatever country header the request
// carries, or none.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, policy, post, relayer, salt, signOpen, signRevoke, signBind, signWithdraw, startAnvil, type Chain, type HotWallet, type Stack, CENT } from "./helpers";

let ch: Chain, s: Stack, hw: HotWallet;
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); await fund(ch, hw.account.address); });
afterAll(() => { ch?.kill(); hw?.cleanup(); });

for (const country of ["US", "KP", "XX", "DE", undefined]) {
  test(`D67 ${country ?? "no header"}: open, bind, withdraw and revoke are all accepted`, async () => {
    const r = relayer(ch, s, { account: hw.account });
    const hdr: Record<string, string> = country ? { "CF-IPCountry": country } : {};
    const u = newOwner(); const vault = await openDirect(ch, s, u, salt(`r-${country}`)); await mint(ch, s.token, vault, 3n * CENT);
    const n = await nonceOf(ch, s, u.address);
    const o = newOwner();
    expect((await post(r, await signOpen(o, s, salt(`o-${country}`), policy(o.address), 0n, await deadline(ch)), hdr)).status).toBe(202);
    expect((await post(r, await signBind(u, s, vault, o.address, "0x000000000000000000000000000000000000beef", n, await deadline(ch)), hdr)).status).toBe(202);
    expect((await post(r, await signWithdraw(u, s, vault, s.token, u.address, 3n * CENT, n + 1n, await deadline(ch)), hdr)).status).toBe(202);
    expect((await post(r, await signRevoke(u, s, vault, n + 2n, await deadline(ch)), hdr)).status).toBe(202);
  });
}

test("D67 the relayer source has no region or country gate left", () => {
  const src = readFileSync(new URL("../../src/relayer/service.ts", import.meta.url), "utf8");
  expect(src).not.toMatch(/region|country|cf-ipcountry/i);
});
