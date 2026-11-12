// R1: fresh agent per master; refuses an agent seen before (for any master) and agent == master.
import { describe, expect, test } from "bun:test";
import { buildApproval } from "../../../src/venues/hyperliquid";
import { freshSigner } from "./helpers";

const NOW = 1_762_800_000_000;
describe("R1 fresh agent", () => {
  test("a reused agent address is refused, also under a different master and in any case", () => {
    const used = new Set<string>();
    const m1 = freshSigner().address, m2 = freshSigner().address, a = freshSigner().address;
    buildApproval(m1, a, NOW, 30, { used });
    expect(() => buildApproval(m1, a, NOW + 1, 30, { used })).toThrow(/used before/);
    expect(() => buildApproval(m2, a, NOW + 1, 30, { used })).toThrow(/used before/);
    expect(() => buildApproval(m2, a.toUpperCase().replace("0X", "0x") as `0x${string}`, NOW + 1, 30, { used })).toThrow(/used before/);
  });
  test("agent == master is refused; a former master can never become an agent", () => {
    const used = new Set<string>();
    const m = freshSigner().address;
    expect(() => buildApproval(m, m, NOW, 30, { used })).toThrow(/differ/);
    buildApproval(m, freshSigner().address, NOW, 30, { used });
    expect(() => buildApproval(freshSigner().address, m, NOW, 30, { used })).toThrow(/used before/);
  });
  test("the same master may approve a second fresh agent (replacement path)", () => {
    const used = new Set<string>();
    const m = freshSigner().address;
    buildApproval(m, freshSigner().address, NOW, 30, { used });
    expect(() => buildApproval(m, freshSigner().address, NOW, 30, { used })).not.toThrow();
  });
  test("process default set also refuses reuse", () => {
    const m = freshSigner().address, a = freshSigner().address;
    buildApproval(m, a, NOW);
    expect(() => buildApproval(freshSigner().address, a, NOW)).toThrow();
  });
});
