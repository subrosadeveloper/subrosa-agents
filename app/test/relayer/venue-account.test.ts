// B:71 / B:80: the relayer submits setVenueAccountBySig like the other BySig calls. Same rules as bind (P-F-02): the
// vault must hold value and the write must change something, so the shared pool never pays for no-op writes.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { deadline, deployStack, fund, newHotWallet, newOwner, nonceOf, openDirect, post, postBare, relayer, salt, settle, signVenueAccount, startAnvil, type Chain, type HotWallet, type Stack } from "./helpers";

let ch: Chain, s: Stack, hw: HotWallet;
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); await fund(ch, hw.account.address); });
afterAll(() => { ch?.kill(); hw?.cleanup(); });
const VENUE = "0x000000000000000000000000000000000000ce11" as const;
const ACCOUNT = `0x${"00".repeat(12)}${"ab".repeat(20)}` as const;

test("a relayed setVenueAccountBySig mines and sets venueAccount[venue]; a repeat is no_value", async () => {
  const u = newOwner(); const vault = await openDirect(ch, s, u, salt("venue-a"));
  const r = relayer(ch, s, { account: hw.account });
  const sign = async () => signVenueAccount(u, s, vault, VENUE, ACCOUNT, await nonceOf(ch, s, u.address), await deadline(ch));
  const empty = await postBare(r, await sign());
  expect(empty.status).toBe(400); expect(empty.json.code).toBe("not_relayed");
  const res = await post(r, await sign()); // post funds the vault
  expect(res.status).toBe(202); await settle(r, [res.json.id], 100);
  expect(r.items.get(res.json.id)!.state).toBe("mined");
  expect(await ch.pub.readContract({ address: vault, abi: s.vaultAbi, functionName: "venueAccount", args: [VENUE] })).toBe(ACCOUNT);
  const again = await postBare(r, await sign());
  expect(again.status).toBe(400); expect(again.json.code).toBe("no_value");
});

test("a venue-account write signed by someone else is refused as bad_sig", async () => {
  const u = newOwner(), other = newOwner(); const vault = await openDirect(ch, s, u, salt("venue-b"));
  const r = relayer(ch, s, { account: hw.account });
  const res = await post(r, await signVenueAccount(other, s, vault, VENUE, ACCOUNT, await nonceOf(ch, s, u.address), await deadline(ch)));
  expect(res.status).toBe(400); expect(res.json.code).toBe("bad_sig");
});
