// Overview §7, Backend §9: Solo 19 USDC/month (1 strategy account, templates), Plus 49 USDC/month (up to 3 accounts,
// custom mandates), set in the deploy config and enforced where accounts and mandates are opened; a payment from a
// strategy master does not count. The 80/10/5/5 split stays in the router.
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { decodeFunctionData, parseAbi } from "viem";
import { brand } from "../../../sdk/src/brands/active";
import { activePlan, type Payment } from "../../../sdk/src/subscription";
import { planGate } from "../../src/enclave/subscription";
import { TEMPLATE_IDS } from "../../src/mandate/parse";
import { api, makeEnv, newUser, onboard } from "./helpers";

const ROOT = path.resolve(import.meta.dir, "../../..");
const NOW = Date.UTC(2026, 10, 29);
const paid = (planId: number, payer: string): Payment => ({ planId, paidUntil: NOW / 1000 + 30 * 86_400, payer });
const PAYER = "0x00000000000000000000000000000000000000a1";

describe("spec gaps: plans", () => {
  test("Solo 19 and Plus 49 USDC a month in the brand and in every deploy config", () => {
    expect(brand.plans).toEqual([
      { id: 1, name: "Solo", priceUsd6: 19_000_000, periodSecs: 2_592_000, maxAccounts: 1, customMandates: false },
      { id: 2, name: "Plus", priceUsd6: 49_000_000, periodSecs: 2_592_000, maxAccounts: 3, customMandates: true },
    ]);
    for (const c of ["99901", "99801", "31337"]) {
      const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, `contracts/script/config/${c}.json`), "utf8"));
      expect(cfg.plans).toEqual(brand.plans);
    }
  });

  test("queue-plans.sh queues queuePlan(1, 19 USDC, 30 days) and queuePlan(2, 49 USDC, 30 days)", () => {
    const out = execFileSync("/bin/bash", [path.join(ROOT, "app/scripts/deploy/queue-plans.sh"), "99901", "--calls-only"], { encoding: "utf8" });
    const abi = parseAbi(["function queuePlan(uint8 id, (uint96 priceUsd6, uint32 periodSecs, bool active) p)"]);
    const rows = out.trim().split("\n").map((l) => l.split(" "));
    expect(rows.map((r) => r[0])).toEqual(["Solo", "Plus"]);
    const args = rows.map((r) => decodeFunctionData({ abi, data: r[1] as `0x${string}` }).args);
    expect(args).toEqual([[1, { priceUsd6: 19_000_000n, periodSecs: 2_592_000, active: true }], [2, { priceUsd6: 49_000_000n, periodSecs: 2_592_000, active: true }]]);
  });

  test("a payment from a strategy master does not count; expired plans do not count", () => {
    const m = "0x00000000000000000000000000000000000000b2";
    expect(activePlan(brand.plans, [paid(1, m)], [m], NOW)).toBeNull();
    expect(activePlan(brand.plans, [paid(1, PAYER)], [m], NOW)?.name).toBe("Solo");
    expect(activePlan(brand.plans, [{ ...paid(2, PAYER), paidUntil: NOW / 1000 - 1 }], [m], NOW)).toBeNull();
  });

  test("Solo opens 1 account and templates only; Plus opens 3 and custom mandates", async () => {
    const claims: Record<string, { tag: string; payments: Payment[] }> = {};
    const gate = planGate(brand.plans, TEMPLATE_IDS, async (m) => claims[m] ?? null);
    const ms = ["0x01", "0x02", "0x03", "0x04"].map((x) => x.padEnd(42, "0"));
    for (const m of ms) claims[m] = { tag: "solo-user", payments: [paid(1, PAYER)] };
    expect(await gate.gate(ms[0], NOW, { kind: "account" })).toBeNull();
    expect(await gate.gate(ms[0], NOW, { kind: "account" })).toBeNull(); // the same account again
    expect(await gate.gate(ms[1], NOW, { kind: "account" })).toBe("plan_account_limit");
    expect(await gate.gate(ms[0], NOW, { kind: "mandate", template: "quiet-dip" })).toBeNull();
    expect(await gate.gate(ms[0], NOW, { kind: "mandate", template: "my-own-rules" })).toBe("plan_custom_mandate");
    for (const m of ms) claims[m] = { tag: "plus-user", payments: [paid(2, PAYER)] };
    for (const m of ms.slice(0, 3)) expect(await gate.gate(m, NOW, { kind: "account" })).toBeNull();
    expect(await gate.gate(ms[3], NOW, { kind: "account" })).toBe("plan_account_limit");
    expect(await gate.gate(ms[1], NOW, { kind: "mandate", template: "my-own-rules" })).toBeNull();
    expect(await gate.gate("0x".padEnd(42, "9"), NOW, { kind: "account" })).toBe("no_plan");
  });

  test("the API refuses to open an account without a plan, and opens it with one", async () => {
    const env = await makeEnv();
    const u1 = newUser(), u2 = newUser();
    const claims: Record<string, { tag: string; payments: Payment[] }> = { [u1.address.toLowerCase()]: { tag: "t", payments: [paid(1, PAYER)] } };
    const app = api(env, undefined, undefined, { plans: planGate(brand.plans, TEMPLATE_IDS, async (m) => claims[m] ?? null) });
    const none = await onboard(app, env, u2);
    expect(none.active.status).toBe(402);
    expect(((await none.active.json()) as { error: string }).error).toBe("no_plan");
    const ok = await onboard(app, env, u1);
    expect(ok.active.status).toBe(200);
  });
});
