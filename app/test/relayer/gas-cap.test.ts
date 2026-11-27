// RC8 (r1-relayer-02): the relayer pays for a withdraw only when the token is listed in the registry and the call fits
// the per-kind gas cap. Anything else is answered with the self-submit hint, and the owner can still send the SAME
// signature on chain themselves: the exit is never gated, the relayer just does not pay for running a token's code.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createWalletClient, http, type Address } from "viem";
import { art, deadline, deployRaw, deployStack, fund, listToken, mint, newHotWallet, newOwner, nonceOf, openDirect, post, relayer, startAnvil, type Chain, type HotWallet, type Stack, CENT } from "./helpers";

let ch: Chain, s: Stack, hw: HotWallet;
beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); await fund(ch, hw.account.address); });
afterAll(() => { ch?.kill(); hw?.cleanup(); });

// A "token" whose every call loops 20,000 times (about 520k gas) and then returns true: what an attacker would list.
// Written out by opcode: creation code copies the 23-byte runtime and returns it.
const BURNER = "0x" + [
  "6017", "600c", "6000", "39", "6017", "6000", "f3", //  CODECOPY(0, 12, 23); RETURN(0, 23)
  "614e20", //                                          PUSH2 20000
  "5b", "6001", "90", "03", "80", "6003", "57", "50", // loop: i = i - 1; JUMPI(3, i); POP
  "6001", "6000", "52", "6020", "6000", "f3", //        MSTORE(0, 1); RETURN(0, 32) = true
].join("");

async function selfSubmit(o: any, req: any) {
  await fund(ch, o.address);
  const w = createWalletClient({ transport: http(ch.rpc), account: o, chain: null as any });
  const a = req.args;
  const hash = await w.writeContract({ address: s.factory, abi: art("AgentVaultFactory").abi, functionName: "withdrawBySig", args: [a.vault, a.token, a.to, a.amount, a.deadline, req.sig], account: o, chain: null, gas: 3_000_000n } as any);
  return (await ch.pub.waitForTransactionReceipt({ hash })).status;
}
const sentCount = () => ch.pub.getTransactionCount({ address: hw.account.address });

test("RC8 a withdraw of an unlisted token is not paid for; the owner sends the same signature and gets the tokens", async () => {
  const r = relayer(ch, s, { account: hw.account });
  const { abi, bytecode } = art("MockERC20");
  const w = createWalletClient({ transport: http(ch.rpc), account: ch.deployer, chain: null as any });
  const h = await w.deployContract({ abi, bytecode, args: ["Other", "OTH", 18], account: ch.deployer, chain: null, gas: 8_000_000n } as any);
  const other = (await ch.pub.waitForTransactionReceipt({ hash: h })).contractAddress as Address;
  const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, other, vault, 99n);
  const req = await signWithdraw(u, vault, other, 99n);
  const before = await sentCount();
  const res = await post(r, req);
  expect(res.status).toBe(400); expect(res.json.code).toBe("not_relayed"); expect(res.json.hint).toBe("self-submit");
  await r.pump();
  expect(await sentCount()).toBe(before);
  expect(await selfSubmit(u, req)).toBe("success");
  expect(await ch.pub.readContract({ address: other, abi, functionName: "balanceOf", args: [u.address] })).toBe(99n);
});

test("RC8 a listed token whose transfer burns gas is refused too_costly, nothing is sent; the owner still withdraws", async () => {
  const r = relayer(ch, s, { account: hw.account });
  const burner = await deployRaw(ch, BURNER as any);
  await listToken(ch, s, burner, 1); // its decimals() answers 1, and the registry lists only a token's own decimals
  const u = newOwner(); const vault = await openDirect(ch, s, u);
  const req = await signWithdraw(u, vault, burner, 1n);
  const before = await sentCount();
  const res = await post(r, req);
  expect(res.status).toBe(400); expect(res.json.code).toBe("too_costly"); expect(res.json.hint).toBe("self-submit");
  await r.pump();
  expect(await sentCount()).toBe(before);
  expect(await selfSubmit(u, req)).toBe("success");
});

test("RC8 a normal listed-token withdraw is well under the cap and is relayed", async () => {
  const r = relayer(ch, s, { account: hw.account });
  const u = newOwner(); const vault = await openDirect(ch, s, u); await mint(ch, s.token, vault, 10n * CENT);
  const res = await post(r, await signWithdraw(u, vault, s.token, 10n * CENT));
  expect(res.status).toBe(202);
  expect(r.items.get(res.json.id)!.gas).toBeLessThan(300_000n);
});

async function signWithdraw(u: any, vault: Address, token: Address, amount: bigint) {
  const { signWithdraw: sw } = await import("./helpers");
  return sw(u, s, vault, token, u.address, amount, await nonceOf(ch, s, u.address), await deadline(ch));
}
