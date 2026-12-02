// Row 82 (O:148-149, B:227): the Paid-event half of the ClaimReader. On a local anvil with the real SubscriptionRouter:
// a payment for the tag keccak256(subSecret), subSecret = keccak256("subscription-secret/v1" || root) (GATE2-M1,
// sdk/src/derive.ts subscriptionSecret, site/src/wiring/session.ts) comes back with its plan,
// paid-until and the wallet that paid; another tag's payment does not; an RPC failure throws, which planGate turns into
// no_plan (openings fail closed).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createPublicClient, createWalletClient, http, keccak256, toHex, type Address, type Hex } from "viem";
import { brand } from "../../../sdk/src/brands/active";
import { subscriptionSecret } from "../../../sdk/src/derive";
import { subscriptionTagOf } from "../../../sdk/src/subscription";
import { planGate, routerPayments } from "../../src/enclave/subscription";
import { TEMPLATE_IDS } from "../../src/mandate/parse";
import { art, deployStack, startAnvil, type Chain, type Stack } from "../relayer/helpers";

let ch: Chain, s: Stack, router: Address, payer: Address, usdc: Address;
const root = keccak256(toHex("a test root"));
const tag: Hex = subscriptionTagOf(subscriptionSecret(root));
const otherTag: Hex = subscriptionTagOf(subscriptionSecret(keccak256(toHex("another root"))));

async function tx(from: Address, to: Address, abi: any, functionName: string, args: unknown[]) {
  const w = createWalletClient({ transport: http(ch.rpc), account: from, chain: null as any });
  const hash = await w.writeContract({ address: to, abi, functionName, args, account: from, chain: null, gas: 1_000_000n } as any);
  const r = await ch.pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${functionName} reverted`);
}

beforeAll(async () => {
  ch = await startAnvil(); s = await deployStack(ch);
  const R = art("SubscriptionRouter"), U = art("MockUSDC"); // MockUSDC emits Transfer like real USDC
  const w = createWalletClient({ transport: http(ch.rpc), account: ch.deployer, chain: null as any });
  const hu = await w.deployContract({ abi: U.abi, bytecode: U.bytecode, args: [], account: ch.deployer, chain: null, gas: 5_000_000n } as any);
  usdc = (await ch.pub.waitForTransactionReceipt({ hash: hu })).contractAddress as Address;
  const p = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
  const h = await w.deployContract({ abi: R.abi, bytecode: R.bytecode, args: [ch.deployer, usdc, p(0xa1), p(0xa2), p(0xa3), p(0xa4)], account: ch.deployer, chain: null, gas: 5_000_000n } as any);
  router = (await ch.pub.waitForTransactionReceipt({ hash: h })).contractAddress as Address;
  for (const pl of brand.plans) await tx(ch.deployer, router, R.abi, "queuePlan", [pl.id, { priceUsd6: BigInt(pl.priceUsd6), periodSecs: pl.periodSecs, active: true }]);
  await ch.rpcReq("evm_increaseTime", [2 * 86_400 + 1]); await ch.rpcReq("evm_mine");
  for (const pl of brand.plans) await tx(ch.deployer, router, R.abi, "applyPlan", [pl.id]);
  payer = "0x00000000000000000000000000000000000c0ffe";
  await ch.rpcReq("anvil_impersonateAccount", [payer]); await ch.rpcReq("anvil_setBalance", [payer, "0x56BC75E2D63100000"]);
  await tx(ch.deployer, usdc, U.abi, "mint", [payer, 1_000_000_000n]);
  await tx(payer, usdc, U.abi, "approve", [router, 1_000_000_000n]);
  await tx(payer, router, R.abi, "pay", [tag, 2, 1, 49_000_000n]);
});
afterAll(() => ch?.kill());

test("the reader returns the tag's Paid events with the paying wallet; another tag gets nothing", async () => {
  const read = routerPayments(ch.pub, router, usdc);
  const got = await read(tag);
  expect(got.length).toBe(1);
  expect(got[0].planId).toBe(2);
  expect(got[0].payer.toLowerCase()).toBe(payer);
  const chainNow = Number((await ch.pub.getBlock()).timestamp);
  expect(got[0].paidUntil).toBeGreaterThanOrEqual(chainNow + 2_592_000 - 5);
  expect(await read(otherTag)).toEqual([]);
});

test("Plus from the reader opens 3 accounts; an RPC failure is no_plan (fail closed)", async () => {
  const read = routerPayments(ch.pub, router, usdc);
  // a payment sent through another token's Transfer is not read as a payer
  await expect(routerPayments(ch.pub, router, s.token)(tag)).rejects.toThrow("Paid without its USDC transfer");
  const now = Number((await ch.pub.getBlock()).timestamp) * 1000;
  const gate = planGate(brand.plans, TEMPLATE_IDS, async () => ({ tag, payments: await read(tag) }));
  const ms = ["0x01", "0x02", "0x03", "0x04"].map((x) => x.padEnd(42, "0"));
  for (const m of ms.slice(0, 3)) expect(await gate.gate(m, now, { kind: "account" })).toBeNull();
  expect(await gate.gate(ms[3], now, { kind: "account" })).toBe("plan_account_limit");
  const down = routerPayments(createPublicClient({ transport: http("http://127.0.0.1:1", { retryCount: 0 }) }), router, usdc);
  const g2 = planGate(brand.plans, TEMPLATE_IDS, async () => ({ tag, payments: await down(tag) }));
  expect(await g2.gate(ms[0], now, { kind: "account" })).toBe("no_plan");
});
