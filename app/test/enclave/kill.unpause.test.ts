// R6 unpause: the operator calls /v1/admin/kill {on:false} with the same sealed token; effective next tick.
// A user's own reduce-only is lifted only by that user's signed request.
import { describe, expect, test } from "bun:test";
import { sealTokenHashes } from "../../src/enclave/api";
import { sha256Hex } from "../../src/enclave/canon";
import { addMaster, api, makeEnv, newUser, signed, activateAgent, pendingAgent } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0);
const OP = "operator-test-token-not-a-secret";

async function setup() {
  const env = await makeEnv();
  await sealTokenHashes(env.sealer, { operator: sha256Hex(OP).slice(2) });
  const app = api(env, () => T0);
  return { env, app };
}
const kill = (app: ReturnType<typeof api>, body: unknown, token = OP) =>
  app.fetch(new Request("http://enclave/v1/admin/kill", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }));

describe("R6 unpause", () => {
  test("operator on then off; the next tick allows new risk again", async () => {
    const { env, app } = await setup();
    const m = await addMaster(env, T0 - 1000, "quiet-dip", { watchlist: ["NVDA", "TSLA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" });
    expect((await kill(app, { scope: "global", on: true })).status).toBe(200);
    env.feeds.snap = { prices: { NVDA: 90 }, highs20d: { NVDA: 100 }, stockExposureUsd: {} };
    const a = await env.runner.tick(T0);
    expect(a.reject).toBe(1);
    expect((await kill(app, { scope: "global", on: false })).status).toBe(200);
    env.feeds.snap = { prices: { NVDA: 90, TSLA: 90 }, highs20d: { NVDA: 100, TSLA: 100 }, stockExposureUsd: {} };
    const b = await env.runner.tick(T0 + 60_000);
    expect(b.allow + b.clip).toBeGreaterThan(0);
    expect(env.runner.killed(m)).toBe(false);
  });

  test("per-master scope, and a wrong token changes nothing", async () => {
    const { env, app } = await setup();
    const m = await addMaster(env, T0 - 1000, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" });
    expect((await kill(app, { scope: m, on: true }, "wrong")).status).toBe(401);
    expect(env.runner.killed(m)).toBe(false);
    expect((await kill(app, { scope: m, on: true })).status).toBe(200);
    expect(env.runner.killed(m)).toBe(true);
    expect((await kill(app, { scope: m, on: false })).status).toBe(200);
    expect(env.runner.killed(m)).toBe(false);
  });

  test("the user's brake: only that user's signed request lifts it; the operator cannot", async () => {
    const { env, app } = await setup();
    const user = newUser(), other = newUser();
    const m = user.address.toLowerCase();
    const path = `/v1/masters/${user.address}/reduce-only`;
    // r2-enclave-01: the brake applies to a master with an active agent (a bare key has nothing to brake)
    await pendingAgent(env, m, "hl-tradexyz", T0 - 1000);
    await activateAgent(env, m, "hl-tradexyz", T0 + 30 * 86_400_000);
    expect((await signed(app, user, "POST", path, {}, { ts: T0 })).status).toBe(200);
    expect(env.runner.killed(m)).toBe(true);
    await kill(app, { scope: "global", on: false });
    await kill(app, { scope: m, on: false });
    expect(env.runner.killed(m)).toBe(true);
    expect((await signed(app, other, "POST", path, { on: false }, { ts: T0 })).status).toBe(401);
    expect(env.runner.killed(m)).toBe(true);
    expect((await signed(app, user, "POST", path, { on: false }, { ts: T0 + 1 })).status).toBe(200);
    expect(env.runner.killed(m)).toBe(false);
  });
});
