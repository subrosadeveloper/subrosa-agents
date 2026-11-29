// RC18 (r1-statements_bot_region-02): the bot's status endpoint returns only what the bot shows: no per-symbol
// notionals that could tie a Telegram chat to a public venue account.
import { describe, expect, test } from "bun:test";
import * as enclaveApi from "../../src/enclave/api";
const { buildApi, sealTokenHashes } = enclaveApi;
const LINK_STATUS_PER_MIN: number = (enclaveApi as { LINK_STATUS_PER_HOUR?: number }).LINK_STATUS_PER_HOUR ?? 6; // r2-enclave-05: now per hour
import { sha256Hex } from "../../src/enclave/canon";
import { addMaster, makeEnv, newUser, signed, testClock, TEST_REGION, withPeer, MON_RTH } from "./helpers";

const BOT = "bot-token-for-tests";

async function linked() {
  const env = await makeEnv();
  await sealTokenHashes(env.sealer, { bot: sha256Hex(BOT).slice(2) });
  const app = withPeer(buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", confirm: env.poster, now: testClock, region: TEST_REGION }));
  const u = newUser();
  const m = await addMaster(env, MON_RTH, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" }, "hl-tradexyz", u.address);
  env.runner.master(m)!.posByVenue = { "hl-tradexyz": { NVDA: 1234.56, AAPL: -40, TSLA: 0 } };
  const code = (await (await signed(app, u, "POST", `/v1/masters/${u.address}/tg-link`, {})).json()).code;
  const bot = (method: string, path: string, body?: unknown) => app.fetch(new Request(`http://e${path}`, { method, headers: { authorization: `Bearer ${BOT}` }, body: body ? JSON.stringify(body) : undefined }));
  const linkId = (await (await bot("POST", "/v1/links/redeem", { code })).json()).linkId;
  return { bot, linkId };
}

describe("RC18 link status shape", () => {
  test("rc18: the response keys are exactly what the bot shows, with a position count and no symbols", async () => {
    const { bot, linkId } = await linked();
    const r = await bot("GET", `/v1/links/${linkId}/status`);
    const j = await r.json();
    expect(Object.keys(j).sort()).toEqual(["drawdown", "keys", "mandate", "positions"]); // r2-enclave-05 buckets; r3-enclave-02 no brake flag
    expect(j.positions).toBe("1-3");
    const text = JSON.stringify(j);
    for (const s of ["NVDA", "AAPL", "1230", "1234"]) expect(text).not.toContain(s);
  });

  test("rc18: bulk polling of one link is rate limited", async () => {
    const { bot, linkId } = await linked();
    const codes: number[] = [];
    for (let i = 0; i < LINK_STATUS_PER_MIN + 2; i++) codes.push((await bot("GET", `/v1/links/${linkId}/status`)).status);
    expect(codes.slice(0, LINK_STATUS_PER_MIN).every((c) => c === 200)).toBe(true);
    expect(codes.at(-1)).toBe(429);
  });
});
