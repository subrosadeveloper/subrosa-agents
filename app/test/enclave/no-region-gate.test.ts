// D67: no country is blocked. The agent and mandate routes serve a request whatever country header or peer it
// arrives with, and reduce-only, status and tg-link answer the same (the enclave has no withdraw or revoke route).
import { describe, expect, test } from "bun:test";
import { buildApi } from "../../src/enclave/api";
import { DAY, makeEnv, newUser, signed, testClock, withPeer, activateAgent, pendingAgent } from "./helpers";

const MANDATE = { template: "quiet-dip", params: { watchlist: ["NVDA"], dipPct: 5, weeklyLimitUsd: 500, venue: "hl-tradexyz" } };
// the codes the removed list closed, plus Tor, unknown and no header at all
const FROM: Record<string, string>[] = ["US", "KP", "IR", "RU", "UA", "CN", "T1", "XX", "DE"].map((c) => ({ "cf-ipcountry": c }));
FROM.push({});

/** The app as a client sees it from behind a proxy that adds these headers. */
const from = (app: { fetch: (r: Request) => Response | Promise<Response> }, h: Record<string, string>) => ({
  fetch: (r: Request) => { const q = new Request(r); for (const [k, v] of Object.entries(h)) q.headers.set(k, v); return app.fetch(q); },
});

async function world(h: Record<string, string>) {
  const env = await makeEnv();
  const app = withPeer(buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", confirm: env.poster, now: testClock }), "198.51.100.20");
  const u = newUser();
  const m = u.address.toLowerCase();
  await pendingAgent(env, m, "hl-tradexyz", testClock() - 1000);
  await activateAgent(env, m, "hl-tradexyz", testClock() + 30 * DAY);
  return { env, app: from(app, h), u, base: `/v1/masters/${u.address}` };
}

describe("D67 no region gate", () => {
  for (const h of FROM) {
    const label = h["cf-ipcountry"] ?? "no header";
    test(`d67: ${label}: mandate, reduce-only, status and tg-link are served`, async () => {
      const { app, u, base } = await world(h);
      expect((await signed(app, u, "POST", `${base}/mandate`, MANDATE)).status).toBe(200);
      expect((await signed(app, u, "POST", `${base}/reduce-only`, { on: true })).status).toBe(200);
      expect((await signed(app, u, "GET", `${base}/status`)).status).toBe(200);
      expect((await signed(app, u, "POST", `${base}/tg-link`, {})).status).toBe(200);
    });
    test(`d67: ${label}: asking for an agent key is never a 403`, async () => {
      const { app, u, base } = await world(h);
      const r = await signed(app, u, "POST", `${base}/agents`, { venue: "hl-kinetiq" });
      expect(r.status).toBe(200);
      expect((await r.json()).agentAddress).toMatch(/^0x[0-9a-fA-F]{40}$/);
    });
  }
});
