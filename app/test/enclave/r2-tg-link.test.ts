// r2-r2_enclave-06: tg-link needs an active agent, keeps one live code per master, is bounded per master, and a mint
// never re-seals the links index (codes live in memory; only redeem and unlink seal).
import { describe, expect, test } from "bun:test";
import { buildApi, sealTokenHashes } from "../../src/enclave/api";
import { sha256Hex } from "../../src/enclave/canon";
import { DEFAULT_LIMITS } from "../../src/enclave/limits";
import { MemorySealer } from "../../src/enclave/sealer";
import { addMaster, makeEnv, MON_RTH, newUser, signed, testClock, TEST_REGION, withPeer } from "./helpers";

const BOT = "bot-token-r2-06";
class CountingSealer extends MemorySealer {
  seals = new Map<string, number>();
  override async seal(name: string, bytes: Uint8Array): Promise<void> { this.seals.set(name, (this.seals.get(name) ?? 0) + 1); return super.seal(name, bytes); }
}

async function setup() {
  const sealer = new CountingSealer();
  const env = await makeEnv({ sealer });
  await sealTokenHashes(env.sealer, { bot: sha256Hex(BOT).slice(2) });
  const app = withPeer(buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", poster: env.poster, now: testClock, region: TEST_REGION }), "203.0.113.60");
  const redeem = (code: string) => app.fetch(new Request("http://e/v1/links/redeem", { method: "POST", body: JSON.stringify({ code }), headers: { authorization: `Bearer ${BOT}` } }));
  const active = async () => { const u = newUser(); await addMaster(env, MON_RTH, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" }, "hl-tradexyz", u.address); return u; };
  return { env, sealer, app, redeem, active };
}

describe("r2-r2_enclave-06 tg-link bounds", () => {
  test("r2-enclave-06: a key with no active agent gets no code and nothing is sealed", async () => {
    const { sealer, app } = await setup();
    for (let i = 0; i < 50; i++) {
      const u = newUser();
      expect((await signed(app, u, "POST", `/v1/masters/${u.address}/tg-link`, {})).status).toBe(409);
    }
    expect(sealer.seals.get("links/index") ?? 0).toBe(0);
  });

  test("r2-enclave-06: one live code per master; a new one replaces the old; mints never seal", async () => {
    const { sealer, app, redeem, active } = await setup();
    const u = await active();
    const a = (await (await signed(app, u, "POST", `/v1/masters/${u.address}/tg-link`, {})).json()).code;
    const b = (await (await signed(app, u, "POST", `/v1/masters/${u.address}/tg-link`, {})).json()).code;
    expect(a).not.toBe(b);
    expect(sealer.seals.get("links/index") ?? 0).toBe(0);
    expect((await redeem(a)).status).toBe(400);
    expect((await redeem(b)).status).toBe(200);
    expect(sealer.seals.get("links/index")).toBe(1);
  });

  test("r2-enclave-06: tg-link is bounded per master", async () => {
    const { app, active } = await setup();
    const u = await active();
    const codes: number[] = [];
    for (let i = 0; i < DEFAULT_LIMITS.tgLinksPerMasterPerHour + 2; i++) codes.push((await signed(app, u, "POST", `/v1/masters/${u.address}/tg-link`, {})).status);
    expect(codes.slice(0, DEFAULT_LIMITS.tgLinksPerMasterPerHour).every((c) => c === 200)).toBe(true);
    expect(codes.at(-1)).toBe(429);
  });
});
