// P-F-02 (port review r1, from the reviewer PoC): the new relayed `bind` kind has no value or no-op check. An owner with one vault that
// holds nothing (self-opened, never funded) can have the relayer pay for any number of binds, including binds that
// change nothing ((0,0) on an unbound vault), all charged to the shared pool (open half). R2 refuses a relayed open for
// a vault without value and r1-relayer-01 refuses no-op exits; bind has neither. Exits keep their own half of the pool,
// so exits are not harmed: Low. This test asserts the SAFE behaviour (a no-op bind on an empty vault is not relayed),
// so it FAILS on c1cb210; the control shows the R2 open refusal for the same empty vault address.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { deadline, deployStack, fund, newHotWallet, newOwner, nonceOf, openDirect, policy, post, postBare, relayer, salt, settle, signBind, signOpen, startAnvil, type Chain, type HotWallet, type Stack } from "./helpers";

let ch: Chain, s: Stack, hw: HotWallet;
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); await fund(ch, hw.account.address); });
afterAll(() => { ch?.kill(); hw?.cleanup(); });
const Z = "0x0000000000000000000000000000000000000000" as const;

test("control (R2): a relayed open of a vault that holds no value is refused", async () => {
  const u = newOwner();
  const r = relayer(ch, s, { account: hw.account });
  const res = await postBare(r, await signOpen(u, s, salt("pf02"), policy(u.address), await nonceOf(ch, s, u.address), await deadline(ch)));
  expect(res.status).toBe(400); expect(res.json.code).toBe("not_relayed");
});

test("P-F-02: no-op binds on an empty vault are relayed and paid from the pool (fails on c1cb210)", async () => {
  const u = newOwner(); const vault = await openDirect(ch, s, u); // never funded
  const r = relayer(ch, s, { account: hw.account });
  let relayed = 0;
  for (let i = 0; i < 5; i++) {
    const res = await postBare(r, await signBind(u, s, vault, Z, Z, await nonceOf(ch, s, u.address), await deadline(ch)));
    if (res.status === 202) { relayed++; await settle(r, [res.json.id], 100); }
  }
  console.log(`P-F-02 result: ${relayed} of 5 no-op binds on an empty vault relayed`);
  expect(relayed).toBe(0);
});

test("P-F-02: a bind that changes the pair on a vault holding value is still relayed and mines", async () => {
  const u = newOwner(); const vault = await openDirect(ch, s, u, salt("pf02b"));
  const r = relayer(ch, s, { account: hw.account });
  const sign = async (acc: `0x${string}`, reg: `0x${string}`) => signBind(u, s, vault, acc, reg, await nonceOf(ch, s, u.address), await deadline(ch));
  const empty = await postBare(r, await sign(u.address, "0x000000000000000000000000000000000000beef"));
  expect(empty.status).toBe(400); expect(empty.json.code).toBe("not_relayed");
  const res = await post(r, await sign(u.address, "0x000000000000000000000000000000000000beef")); // post funds the vault
  expect(res.status).toBe(202); await settle(r, [res.json.id], 100);
  expect(r.items.get(res.json.id)!.state).toBe("mined");
  const again = await postBare(r, await sign(u.address, "0x000000000000000000000000000000000000beef"));
  expect(again.status).toBe(400); expect(again.json.code).toBe("no_value");
});
