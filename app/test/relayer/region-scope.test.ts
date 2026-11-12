// R4: the region gate (todo 13) applies to open and venueAccount only; withdraw and revoke never see it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, policy, post, relayer, salt, signOpen, signRevoke, signVenue, signWithdraw, startAnvil, type Chain, type HotWallet, type Stack, CENT } from "./helpers";

let ch: Chain, s: Stack, hw: HotWallet;
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); await fund(ch, hw.account.address); });
afterAll(() => { ch?.kill(); hw?.cleanup(); });

for (const country of ["US", undefined]) {
  test(`R4 closed region (${country ?? "no header"}): open and venueAccount 403, withdraw and revoke 202`, async () => {
    const r = relayer(ch, s, { account: hw.account });
    const hdr: Record<string, string> = country ? { "CF-IPCountry": country } : {};
    const u = newOwner(); const vault = await openDirect(ch, s, u, salt(`r-${country}`)); await mint(ch, s.token, vault, 3n * CENT);
    const n = await nonceOf(ch, s, u.address);
    const o = newOwner();
    const op = await post(r, await signOpen(o, s, salt("r"), policy(o.address), 0n, await deadline(ch)), hdr);
    expect(op.status).toBe(403); expect(op.json.allowed).toBe(false);
    const va = await post(r, await signVenue(u, s, vault, o.address, ("0x" + "cd".repeat(32)) as `0x${string}`, n, await deadline(ch)), hdr);
    expect(va.status).toBe(403);
    const w = await post(r, await signWithdraw(u, s, vault, s.token, u.address, 3n * CENT, n, await deadline(ch)), hdr);
    expect(w.status).toBe(202);
    const v = await post(r, await signRevoke(u, s, vault, n + 1n, await deadline(ch)), hdr);
    expect(v.status).toBe(202);
  });
}

test("R4 open region (DE): open and venueAccount pass the gate", async () => {
  const r = relayer(ch, s, { account: hw.account });
  const o = newOwner();
  expect((await post(r, await signOpen(o, s, salt("de"), policy(o.address), 0n, await deadline(ch)), { "CF-IPCountry": "DE" })).status).toBe(202);
  const u = newOwner(); const vault = await openDirect(ch, s, u, salt("de2"));
  const va = await post(r, await signVenue(u, s, vault, o.address, ("0x" + "ef".repeat(32)) as `0x${string}`, await nonceOf(ch, s, u.address), await deadline(ch)), { "CF-IPCountry": "DE" });
  expect(va.status).toBe(202);
});
