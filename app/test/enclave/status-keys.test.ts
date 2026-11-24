// Todo 29 gap 1: the status route lists every agent key the master has (requested, active, expired), so the web app can
// offer a freshly requested key for approval and show a new key's expiry. keyExpiries keeps its near-expiry meaning
// (the renewal warning).
import { describe, expect, test } from "bun:test";
import { api, DAY, makeEnv, newUser, signed, onboard } from "./helpers";

const T0 = Date.UTC(2026, 10, 19, 15, 0);

describe("todo 29 gap 1: status lists requested and fresh keys", () => {
  test("a master with no seat lists nothing; an approved key is active with its expiry; keyExpiries stays near-expiry only", async () => {
    const env = await makeEnv();
    const u = newUser();
    let t = T0;
    const app = api(env, () => t);
    const status = async () => (await (await signed(app, u, "GET", `/v1/masters/${u.address}/status`, undefined, { ts: ++t })).json()) as {
      keys: { venue: string; state: string; validUntilMs: number | null; expiresSoon: boolean }[]; keyExpiries: unknown[];
    };
    // before a venue accepted an approval the master has no seat: nothing is listed for it, and status is not its route
    expect((await signed(app, u, "GET", `/v1/masters/${u.address}/status`, undefined, { ts: ++t })).status).toBe(401);
    expect((await onboard(app, env, u, "hl-tradexyz", () => ++t)).active.status).toBe(200);
    let s: Awaited<ReturnType<typeof status>>;
    s = await status();
    expect(s.keys.length).toBe(1);
    expect(s.keys[0]).toMatchObject({ venue: "hl-tradexyz", state: "active", expiresSoon: false });
    expect(s.keys[0].validUntilMs!).toBeGreaterThan(t + 24 * DAY);
    expect(s.keyExpiries).toEqual([]);

    // near expiry: the renewal warning is unchanged and the key still lists
    t = s.keys[0].validUntilMs! - DAY;
    s = await status();
    expect(s.keys[0]).toMatchObject({ state: "active", expiresSoon: true });
    expect(s.keyExpiries.length).toBe(1);
    t = s.keys[0].validUntilMs! + 1;
    s = await status();
    expect(s.keys[0]).toMatchObject({ state: "expired" });
  });
});
