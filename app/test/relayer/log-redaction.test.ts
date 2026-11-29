// R7: request logs keep kind, id, tx hash and error code only; never an IP, vault, owner or header value.
// X-Forwarded-For is discarded (never read, never stored).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { makeLogger } from "../../src/relayer/log";
import { deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, policy, post, relayer, salt, settle, signOpen, signWithdraw, startAnvil, type Chain, type HotWallet, type Stack, CENT } from "./helpers";

let ch: Chain, s: Stack, hw: HotWallet;
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); await fund(ch, hw.account.address); });
afterAll(() => { ch?.kill(); hw?.cleanup(); });

test("R7 logs hold only kind/id/txHash/code; no IP, vault, owner or forwarded header", async () => {
  const lines: string[] = [];
  const r = relayer(ch, s, { account: hw.account, log: makeLogger((l) => lines.push(l)) });
  const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, s.token, vault, 11n * CENT);
  const hdr = { "CF-IPCountry": "DE", "X-Forwarded-For": "198.51.100.77, 203.0.113.8", "X-Real-IP": "192.0.2.44" };
  const w = await post(r, await signWithdraw(u, s, vault, s.token, u.address, 11n * CENT, await nonceOf(ch, s, u.address), await deadline(ch)), hdr);
  const o = newOwner();
  const op = await post(r, await signOpen(o, s, salt("log"), policy(o.address), 0n, await deadline(ch)), hdr);
  await post(r, { kind: "revoke", args: { vault, deadline: "1" }, sig: "0x" + "00".repeat(65) }, hdr); // refused: logged with code
  await settle(r, [w.json.id, op.json.id]);
  expect(lines.length).toBeGreaterThan(4);
  const blob = lines.join("\n").toLowerCase();
  for (const bad of ["198.51.100.77", "203.0.113.8", "192.0.2.44", "127.0.0.1", vault, u.address, o.address, s.token, "x-forwarded-for"]) {
    expect(blob.includes(bad.toLowerCase())).toBe(false);
  }
  for (const l of lines) for (const k of Object.keys(JSON.parse(l))) expect(["event", "kind", "id", "txHash", "code"]).toContain(k);
  expect(lines.some((l) => l.includes('"code":"expired"'))).toBe(true);
  // nothing derived from headers is kept on the stored item either
  expect(JSON.stringify([...r.items.values()], (_k, v) => (typeof v === "bigint" ? v.toString() : v))).not.toContain("198.51.100.77");
});

test("R7 the logger drops any field outside the allowed set, even if a caller passes one", () => {
  const lines: string[] = [];
  const log = makeLogger((l) => lines.push(l));
  log({ event: "queued", kind: "withdraw", id: "0x" + "a".repeat(64), vault: "0x" + "1".repeat(40), ip: "1.2.3.4" } as any);
  log({ event: "refused", code: "1.2.3.4", kind: "0x" + "2".repeat(40) } as any);
  expect(lines[0]).toBe(JSON.stringify({ event: "queued", kind: "withdraw", id: "0x" + "a".repeat(64) }));
  expect(lines[1]).toBe(JSON.stringify({ event: "refused" }));
});
