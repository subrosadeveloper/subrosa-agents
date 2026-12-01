// D79: Plus is read from the on-chain plan payment. The chain claim reader feeds both the plan gate (custom mandate
// is Plus) and the weekly attestation check. Solo refused, Plus allowed, expired Plus refused, RPC error refused.
import { describe, expect, test } from "bun:test";
import { encodeAbiParameters, keccak256, pad, toEventSelector, toHex, type Hex } from "viem";
import { chainClaimReader, planGate, routerPayments, sealedTagBook, weeklyGate } from "../../src/enclave/subscription";
import { subrosa } from "../../../sdk/src/brands/subrosa.config";

const PLANS = subrosa.plans;
const ROUTER = "0x00000000000000000000000000000000000000a1", USDC = "0x00000000000000000000000000000000000000b2";
const MASTER = "0x00000000000000000000000000000000000000c3", PAYER = "0x00000000000000000000000000000000000000d4";
const TAG = keccak256(toHex("subscription/v1 test")), NOW = 1_800_000_000_000;
const TRANSFER = toEventSelector("Transfer(address,address,uint256)");

function memSealer() {
  const m = new Map<string, Uint8Array>();
  return { seal: async (n: string, b: Uint8Array) => { m.set(n, b); }, unseal: async (n: string) => m.get(n)!, has: async (n: string) => m.has(n) };
}
/** A fake chain: one Paid for TAG with `planId` until `untilS`, paid by PAYER; `fail` = every read errors. */
function chain(o: { planId: number; untilS: number } | null, fail = false) {
  const tx = "0x" + "11".repeat(32) as Hex;
  return {
    getLogs: async () => {
      if (fail) throw new Error("rpc down");
      return o ? [{ removed: false, transactionHash: tx, logIndex: 5, args: { accountTag: TAG, planId: o.planId, periods: 1, paidUntil: BigInt(o.untilS), amount: 1n } }] : [];
    },
    getTransactionReceipt: async () => ({ logs: [{ address: USDC, logIndex: 2, topics: [TRANSFER, pad(PAYER), pad(ROUTER)], data: encodeAbiParameters([{ type: "uint256" }], [1n]) }] }),
  } as never;
}
async function gates(o: { planId: number; untilS: number } | null, fail = false) {
  const tags = sealedTagBook(memSealer());
  await tags.put(MASTER, TAG);
  const read = chainClaimReader(tags, routerPayments(chain(o, fail), ROUTER, USDC));
  return { plan: planGate(PLANS, ["quiet-dip"], read), weekly: weeklyGate(PLANS, read) };
}
const custom = { kind: "mandate" as const, template: "custom" };
const live = Math.floor(NOW / 1000) + 86_400, gone = Math.floor(NOW / 1000) - 1;

describe("chain claim reader (D79)", () => {
  test("Solo: custom mandate refused, weekly attestation off", async () => {
    const g = await gates({ planId: 1, untilS: live });
    expect(await g.plan.gate(MASTER, NOW, custom)).toBe("plan_custom_mandate");
    expect(await g.weekly(MASTER, NOW)).toBe(false);
  });
  test("Plus: custom mandate allowed, weekly attestation on", async () => {
    const g = await gates({ planId: 2, untilS: live });
    expect(await g.plan.gate(MASTER, NOW, custom)).toBeNull();
    expect(await g.weekly(MASTER, NOW)).toBe(true);
  });
  test("expired Plus: refused on both", async () => {
    const g = await gates({ planId: 2, untilS: gone });
    expect(await g.plan.gate(MASTER, NOW, custom)).toBe("no_plan");
    expect(await g.weekly(MASTER, NOW)).toBe(false);
  });
  test("RPC error: refused on both (fail closed)", async () => {
    const g = await gates({ planId: 2, untilS: live }, true);
    expect(await g.plan.gate(MASTER, NOW, custom)).toBe("no_plan");
    expect(await g.weekly(MASTER, NOW)).toBe(false);
  });
  test("no tag named for the master: no claim, refused", async () => {
    const read = chainClaimReader(sealedTagBook(memSealer()), async () => { throw new Error("never read"); });
    expect(await read(MASTER)).toBeNull();
    expect(await weeklyGate(PLANS, read)(MASTER, NOW)).toBe(false);
  });
  test("a zero or malformed tag is never stored", async () => {
    const t = sealedTagBook(memSealer());
    await expect(t.put(MASTER, `0x${"0".repeat(64)}` as Hex)).rejects.toThrow();
    await expect(t.put(MASTER, "0x1234" as Hex)).rejects.toThrow();
  });
});
