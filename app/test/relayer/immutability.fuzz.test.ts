// R1: the relayer cannot change what was signed. 500 runs: sign a valid action, mutate exactly one field (vault,
// token, to, amount, account, venue, owner, salt, a policy field, deadline), then
//   (a) the relayer refuses it before sending (bad_sig, or bad_args when the vault is not a vault at all), and
//   (b) the factory itself reverts the tampered calldata on anvil (BadSigner; NotVault for a non-vault address).
// The untampered request for each kind passes the same checks, so the refusals are caused by the mutation.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { decodeErrorResult, type Address, type Hex } from "viem";
import { encodeCall, FACTORY_ABI, parseRequest, type Kind } from "../../src/relayer/calls";
import { deadline, deployStack, fund, mint, newHotWallet, newOwner, nonceOf, openDirect, policy, post, relayer, salt, signOpen, signRevoke, signBind, signVenueAccount, signWithdraw, startAnvil, type Chain, type HotWallet, type Stack, CENT } from "./helpers";

const RUNS = 500;
let ch: Chain, s: Stack, hw: HotWallet;
let seed = Number(process.env.FUZZ_SEED ?? 0x5eed1);
const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 2 ** 32; };
const rint = (n: number) => Math.floor(rnd() * n);
const rhex = (bytes: number) => ("0x" + Array.from({ length: bytes }, () => rint(256).toString(16).padStart(2, "0")).join("")) as Hex;

beforeAll(async () => { ch = await startAnvil(); s = await deployStack(ch); hw = newHotWallet(); await fund(ch, hw.account.address); });
afterAll(() => { ch?.kill(); hw?.cleanup(); });

function factoryError(e: any): string {
  for (let x = e, d = 0; x && d < 8; d++, x = x.cause) {
    const data = x.data?.data ?? x.data;
    if (typeof data === "string" && data.startsWith("0x") && data.length >= 10) {
      try { return decodeErrorResult({ abi: FACTORY_ABI, data: data as Hex }).errorName; } catch { return "unknown"; }
    }
  }
  return "none";
}

test(`R1 ${RUNS} single-field mutations: relayer refuses, factory reverts BadSigner`, async () => {
  const r = relayer(ch, s, { account: hw.account });
  const o = newOwner(), o2 = newOwner();
  const vault = await openDirect(ch, s, o), vault2 = await openDirect(ch, s, o2, salt("other"));
  await mint(ch, s.token, vault, 10n ** 12n);
  const venue = rhex(20) as Address;
  const dl = await deadline(ch, 86400);
  const n = await nonceOf(ch, s, o.address);
  const fresh = newOwner();
  const build = async (k: Kind) => {
    if (k === "open") return signOpen(fresh, s, salt("fz"), policy(fresh.address), 0n, dl);
    if (k === "withdraw") return signWithdraw(o, s, vault, s.token, o.address, 1000n * CENT, n, dl);
    if (k === "revoke") return signRevoke(o, s, vault, n, dl);
    if (k === "bind") return signBind(o, s, vault, venue, "0x000000000000000000000000000000000000beef", n, dl);
    return signVenueAccount(o, s, vault, venue, rhex(32) as Hex, n, dl);
  };
  const FIELDS: Record<Kind, string[]> = {
    open: ["owner", "salt", "deadline", "policy.agent", "policy.agentUntil", "policy.dayCapUsd6", "policy.maxTradeUsd6", "policy.maxSlippageBps"],
    withdraw: ["vault", "token", "to", "amount", "deadline"],
    revoke: ["vault", "deadline"],
    bind: ["vault", "hlAccount", "registrar", "deadline"],
    venueAccount: ["vault", "venue", "account", "deadline"],
  };
  // control: every untampered request passes the relayer's checks (simulated, not sent)
  for (const k of ["open", "withdraw", "revoke", "bind", "venueAccount"] as Kind[]) {
    const p = parseRequest(await build(k));
    if (!p.ok) throw new Error(p.detail);
    await ch.pub.call({ account: hw.account.address, to: s.factory, data: encodeCall(k, p.value.args, p.value.sig) });
  }
  const seen: Record<string, number> = {};
  for (let i = 0; i < RUNS; i++) {
    const kinds: Kind[] = ["open", "withdraw", "revoke", "bind", "venueAccount"];
    const kind = kinds[i % kinds.length];
    const req: any = structuredClone(await build(kind));
    const field = FIELDS[kind][rint(FIELDS[kind].length)];
    const [a, b] = field.split(".");
    const tgt = b ? req.args[a] : req.args;
    const key = b ?? a;
    const old = tgt[key];
    let expectErr = "BadSigner";
    switch (key) {
      case "vault": if (rnd() < 0.5) tgt[key] = vault2; else { tgt[key] = rhex(20); expectErr = "NotVault"; } break;
      case "salt": case "account": tgt[key] = rhex(32); break;
      case "deadline": tgt[key] = old + 1n + BigInt(rint(1e6)); break;
      case "amount": tgt[key] = rnd() < 0.5 ? old + 1n + BigInt(rint(1e9)) : old - 1n - BigInt(rint(999)); break;
      case "maxSlippageBps": tgt[key] = (old + 1 + rint(1999)) % 2001; if (tgt[key] === old) tgt[key] = (old + 1) % 2001; break;
      case "agentUntil": case "dayCapUsd6": case "maxTradeUsd6": tgt[key] = old + 1n + BigInt(rint(1e9)); break;
      default: tgt[key] = rhex(20); // owner, token, to, venue, agent
    }
    seen[`${kind}.${field}`] = (seen[`${kind}.${field}`] ?? 0) + 1;
    // (a) relayer refuses before sending
    const res = await post(r, req);
    expect(res.status).toBe(400);
    expect(expectErr === "NotVault" ? ["bad_args"] : ["bad_sig"]).toContain(res.json.code);
    // (b) the factory reverts the very same tampered calldata
    const p = parseRequest(JSON.parse(JSON.stringify(req, (_k, v) => (typeof v === "bigint" ? v.toString() : v))));
    if (!p.ok) throw new Error(p.detail);
    let err = "none";
    try { await ch.pub.call({ account: hw.account.address, to: s.factory, data: encodeCall(kind, p.value.args, p.value.sig) }); } catch (e) { err = factoryError(e); }
    expect(err).toBe(expectErr);
  }
  expect(Object.keys(seen).length).toBe(23); // every field of every kind was mutated at least once
  expect(await ch.pub.getTransactionCount({ address: hw.account.address })).toBe(0); // nothing was ever sent
  expect(r.items.size).toBe(0);
});
