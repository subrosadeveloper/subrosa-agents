// r2-r2_enclave-05: the bot gets a coarse, slowly changing status: position count as none / 1-3 / 4+, drawdown from
// peak as a bucket, key expiry as ok / under 7 days / expired, served from a snapshot at most an hour old, a few reads
// per link per hour. No numbers the bot host could match against a public venue account.
import { describe, expect, test } from "bun:test";
import * as enclaveApi from "../../src/enclave/api";
import { sha256Hex } from "../../src/enclave/canon";
import { describeStatus } from "../../src/bot/core";
import { addMaster, DAY, makeEnv, MON_RTH, newUser, signed, TEST_REGION, withPeer } from "./helpers";

const { buildApi, sealTokenHashes } = enclaveApi;
const PER_HOUR: number = (enclaveApi as { LINK_STATUS_PER_HOUR?: number }).LINK_STATUS_PER_HOUR ?? 6;
const BOT = "bot-token-r2-05";

async function linked() {
  const env = await makeEnv();
  await sealTokenHashes(env.sealer, { bot: sha256Hex(BOT).slice(2) });
  let t = MON_RTH;
  const app = withPeer(buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", poster: env.poster, now: () => t, region: TEST_REGION }));
  const u = newUser();
  const m = await addMaster(env, MON_RTH - 25 * DAY, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" }, "hl-tradexyz", u.address);
  const st = env.runner.master(m)!;
  st.posByVenue = { "hl-tradexyz": { NVDA: 1234.56, AAPL: -40, TSLA: 0 } };
  st.peakEquityUsd = 10_000; st.lastEquityUsd = 9_730;
  const code = (await (await signed(app, u, "POST", `/v1/masters/${u.address}/tg-link`, {}, { ts: t })).json()).code;
  const bot = (method: string, path: string, body?: unknown) => app.fetch(new Request(`http://e${path}`, { method, headers: { authorization: `Bearer ${BOT}` }, body: body ? JSON.stringify(body) : undefined }));
  const linkId = (await (await bot("POST", "/v1/links/redeem", { code })).json()).linkId;
  return { bot, linkId, st, setT: (x: number) => { t = x; } };
}

describe("r2-r2_enclave-05 coarse bot status", () => {
  test("r2-enclave-05: only buckets, no numbers", async () => {
    const { bot, linkId } = await linked();
    const j = await (await bot("GET", `/v1/links/${linkId}/status`)).json();
    expect(Object.keys(j).sort()).toEqual(["drawdown", "keys", "killed", "mandate", "positions"]);
    expect(j.positions).toBe("1-3");
    expect(j.drawdown).toBe("1-5%");
    expect(j.keys).toEqual([{ venue: "hl-tradexyz", state: "under 7 days" }]);
    expect(JSON.stringify(j)).not.toMatch(/:\s*-?\d/); // no numeric field at all
  });

  test("r2-enclave-05: a snapshot is served for up to an hour, so polling learns nothing new", async () => {
    const { bot, linkId, st, setT } = await linked();
    const a = await (await bot("GET", `/v1/links/${linkId}/status`)).json();
    st.posByVenue = { "hl-tradexyz": { NVDA: 1, AAPL: 1, TSLA: 1, MSFT: 1, AMZN: 1 } }; st.lastEquityUsd = 8_000;
    setT(MON_RTH + 30 * 60_000);
    expect(await (await bot("GET", `/v1/links/${linkId}/status`)).json()).toEqual(a);
    setT(MON_RTH + 61 * 60_000);
    const b = await (await bot("GET", `/v1/links/${linkId}/status`)).json();
    expect(b.positions).toBe("4+");
    expect(b.drawdown).toBe("over 5%");
  });

  test("r2-enclave-05: a few reads per link per hour", async () => {
    const { bot, linkId } = await linked();
    const codes: number[] = [];
    for (let i = 0; i < PER_HOUR + 2; i++) codes.push((await bot("GET", `/v1/links/${linkId}/status`)).status);
    expect(codes.slice(0, PER_HOUR).every((c) => c === 200)).toBe(true);
    expect(codes.at(-1)).toBe(429);
    expect(PER_HOUR).toBeLessThanOrEqual(12);
  });

  test("r2-enclave-05: the bot copy names drawdown from peak, never 'Today'", () => {
    const text = describeStatus(1, { mandate: "steady", positions: "1-3", drawdown: "1-5%", killed: false, keys: [{ venue: "hl-tradexyz", state: "under 7 days" }] } as never);
    expect(text).not.toContain("Today");
    expect(text).toContain("Down from peak: 1-5%");
    expect(text).toContain("Open positions: 1-3");
    expect(text).toContain("Agent key for hl-tradexyz: under 7 days left");
  });
});
