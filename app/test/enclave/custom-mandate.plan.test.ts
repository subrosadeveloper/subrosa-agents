// Custom mandates are Plus only (Overview 149), enforced by the enclave's plan gate, not only in the UI: Solo is
// refused, Plus saves it, and with no plan gate configured a custom mandate is refused (fail closed) while the
// starter templates are unchanged.
import { describe, expect, test } from "bun:test";
import { brand } from "../../../sdk/src/brands/active";
import type { Payment } from "../../../sdk/src/subscription";
import { planGate } from "../../src/enclave/subscription";
import { TEMPLATE_IDS } from "../../src/mandate/parse";
import { api, makeEnv, newUser, onboard, owned } from "./helpers";

const PAYER = "0x00000000000000000000000000000000000000a1";
const paid = (planId: number): Payment => ({ planId, paidUntil: Math.floor(Date.now() / 1000) + 400 * 86_400, payer: PAYER });
const CUSTOM = { template: "custom", params: { rules: [{ template: "protect", params: { dropPct: 12, coverRatio: 0.4, stocks: ["TSLA"] } }] } };
const STARTER = { template: "protect", params: { dropPct: 12, coverRatio: 0.4, stocks: ["TSLA"] } };

async function setup(planId: number | null) {
  const env = await makeEnv();
  const u = newUser();
  const claims: Record<string, { tag: string; payments: Payment[] }> = planId === null ? {} : { [u.address.toLowerCase()]: { tag: "t", payments: [paid(planId)] } };
  const app = api(env, undefined, undefined, planId === null ? {} : { plans: planGate(brand.plans, TEMPLATE_IDS, async (m) => claims[m] ?? null) });
  expect((await onboard(app, env, u)).active.status).toBe(200);
  const post = (b: unknown) => owned(app, u.address, "POST", `/v1/masters/${u.address}/mandate`, b);
  return { post };
}

describe("custom mandate: plan gate on the server", () => {
  test("Solo: a starter template saves, a custom mandate is refused with plan_custom_mandate", async () => {
    const { post } = await setup(1);
    expect((await post(STARTER)).status).toBe(200);
    const r = await post(CUSTOM);
    expect(r.status).toBe(402);
    expect(((await r.json()) as { error: string }).error).toBe("plan_custom_mandate");
  });
  test("Plus: a custom mandate saves and returns its hash", async () => {
    const { post } = await setup(2);
    const r = await post(CUSTOM);
    expect(r.status).toBe(200);
    expect(((await r.json()) as { mandateHash: string }).mandateHash).toMatch(/^0x[0-9a-f]{64}$/);
  });
  test("no plan gate configured: custom is refused (fail closed), a starter template still saves", async () => {
    const { post } = await setup(null);
    expect((await post(CUSTOM)).status).toBe(402);
    expect((await post(STARTER)).status).toBe(200);
  });
});
