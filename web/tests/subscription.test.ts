// Rows 81/82: Overview §7 (Solo 19, Plus 49 USDC a month on Elysium) and Backend §9 (paid from a different account
// than any strategy master, to the router that splits 80/10/5/5).
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeFunctionData, parseAbi, type Hex } from "viem";
import { clear, currentMasters, derive, receiptSecretFor, subscriptionTag } from "../src/wiring/session";
import { PAYER_IS_MASTER, payPlan, plans, ROUTER_ABI, routerFor } from "../src/wiring/subscription";
import { keccak256 } from "viem";
import { setWallet } from "../src/wiring/wallet";
import { setup } from "../test/wiring/helpers";

const ERC20 = parseAbi(["function approve(address spender, uint256 amount) returns (bool)"]);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); });

describe("subscription pay flow", () => {
  it("offers Solo 19 and Plus 49 USDC a month", () => {
    expect(plans().map((p) => [p.name, p.priceUsd6 / 1e6, p.maxAccounts])).toEqual([["Solo", 19, 1], ["Plus", 49, 3]]);
  });

  it("pays Plus from the connected wallet: an exact allowance, then pay with the price as the cap", async () => {
    const f = setup();
    await derive();
    const mined: Hex[] = [];
    await payPlan(2, 1, { waitMined: async (h) => { mined.push(h); } });
    const { router, usdc } = routerFor(31337);
    expect(f.calls.sent.map((t) => t.to)).toEqual([usdc, router]);
    const a = decodeFunctionData({ abi: ERC20, data: f.calls.sent[0].data });
    expect(a.args).toEqual([router, 49_000_000n]);
    const p = decodeFunctionData({ abi: ROUTER_ABI, data: f.calls.sent[1].data });
    expect(p.functionName).toBe("pay");
    expect(p.args).toEqual([subscriptionTag(), 2, 1, 49_000_000n]);
    expect(mined).toHaveLength(1);
  });

  it("refuses a payer that is one of the user's strategy masters, before anything is sent", async () => {
    const f = setup();
    await derive();
    const m = currentMasters()[1];
    setWallet({ ...f.w, address: m.address });
    await expect(payPlan(1, 1, { waitMined: async () => {} })).rejects.toThrow(PAYER_IS_MASTER);
    expect(f.calls.sent).toHaveLength(0);
  });

  it("the tag names no strategy account and is not a statement tag", async () => {
    setup();
    await derive();
    const tag = subscriptionTag().toLowerCase();
    for (const m of currentMasters()) {
      expect(tag).not.toContain(m.address.toLowerCase().slice(2));
      expect(tag).not.toBe(keccak256(receiptSecretFor(m)).toLowerCase());
    }
  });

  it("needs the accounts derived and a supported chain", async () => {
    setup();
    await expect(payPlan(1)).rejects.toThrow(/derive your accounts again/);
    clear();
    setup(1);
    await derive();
    await expect(payPlan(1, 1, { waitMined: async () => {} })).rejects.toThrow(/no Subrosa contracts on chain 1/);
  });

  it("refuses an unknown plan and more than 12 months", async () => {
    setup();
    await derive();
    await expect(payPlan(7, 1, { waitMined: async () => {} })).rejects.toThrow(/not offered/);
    await expect(payPlan(1, 13, { waitMined: async () => {} })).rejects.toThrow(/1 to 12 months/);
  });
});
