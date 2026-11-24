// r3-r3_enclave-02: the bot's status cannot pin public venue events. Key state is judged once per UTC day against a
// per-key threshold (no flip at validUntil - 7 d or validUntil to the hour), the brake flag is not sent, and the
// position snapshot belongs to a fixed UTC hour, not to the bot's first read.
import { describe, expect, test } from "bun:test";
import * as enclaveApi from "../../src/enclave/api";
import { sha256Hex } from "../../src/enclave/canon";
import { DAY, makeEnv, newUser, signed, TEST_REGION, withPeer, activateAgent, pendingAgent } from "./helpers";
import { parseMandate } from "../../src/mandate/parse";

const { buildApi, sealTokenHashes } = enclaveApi;
const keyState = enclaveApi.keyState as (v: number, t: number, j?: [number, number]) => string;
const BOT = "bot-token-r3-02";
const HOUR = 3_600_000;
const D0 = Date.UTC(2026, 10, 16); // a UTC midnight

async function linked(validUntilMs: number, t0: number) {
  const env = await makeEnv();
  await sealTokenHashes(env.sealer, { bot: sha256Hex(BOT).slice(2) });
  let t = t0;
  const app = withPeer(buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", confirm: env.poster, now: () => t, region: TEST_REGION }));
  const u = newUser(), m = u.address.toLowerCase() as `0x${string}`;
  await pendingAgent(env, m, "hl-tradexyz", t0);
  await activateAgent(env, m, "hl-tradexyz", validUntilMs);
  await env.runner.setMandate(m, parseMandate("quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" }, t0, "testnet"));
  const code = (await (await signed(app, u, "POST", `/v1/masters/${u.address}/tg-link`, {}, { ts: t })).json()).code;
  const bot = (method: string, path: string, body?: unknown) => app.fetch(new Request(`http://e${path}`, { method, headers: { authorization: `Bearer ${BOT}` }, body: body ? JSON.stringify(body) : undefined }));
  const linkId = (await (await bot("POST", "/v1/links/redeem", { code })).json()).linkId;
  const read = async () => (await bot("GET", `/v1/links/${linkId}/status`)).json();
  return { env, m, read, setT: (x: number) => { t = x; } };
}

describe("r3-r3_enclave-02 bot status pins no public event", () => {
  test("r3-enclave-02: two reads straddling validUntil - 7 d inside one UTC day return the same key state", async () => {
    const validUntil = D0 + 7 * DAY + 12 * HOUR + 17 * 60_000; // the old flip lands at D0 12:17
    const { read, setT } = await linked(validUntil, D0 + 12 * HOUR);
    const a = await read();
    setT(D0 + 12 * HOUR + 34 * 60_000);
    const b = await read();
    expect(b.keys).toEqual(a.keys);
    setT(D0 + 23 * HOUR + 59 * 60_000);
    expect((await read()).keys).toEqual(a.keys);
  });

  test("r3-enclave-02: key state is constant through every UTC day, for any key and threshold", () => {
    for (let k = 0; k < 200; k++) {
      const v = D0 + 10 * DAY + Math.floor(Math.random() * 3 * DAY), j: [number, number] = [Math.random(), Math.random()];
      for (let day = D0; day < v + 3 * DAY; day += DAY) {
        const first = keyState(v, day, j);
        for (let m = 0; m < 24 * 60; m += 37) expect(keyState(v, day + m * 60_000, j)).toBe(first);
      }
      // the warning starts 6 to 8 days ahead; "expired" never shows before the key really expired
      const warnDay = [...Array(20).keys()].map((i) => D0 + i * DAY).find((d) => keyState(v, d, j) !== "ok")!;
      expect(v - warnDay).toBeGreaterThan(5 * DAY);
      expect(v - warnDay).toBeLessThanOrEqual(8 * DAY);
      for (let d = D0; d < v; d += DAY) expect(keyState(v, d, j)).not.toBe("expired");
      expect(keyState(v, v + 2 * DAY + 1, j)).toBe("expired");
    }
  });

  test("r3-enclave-02: the brake flag is not sent, so the bot cannot date an exit withdrawal", async () => {
    const { env, m, read, setT } = await linked(D0 + 30 * DAY, D0 + 15 * HOUR);
    const a = await read();
    expect("killed" in a).toBe(false);
    await env.runner.setUserBrake(m, !env.runner.master(m)!.userBrake);
    setT(D0 + 15 * HOUR + 10 * 60_000);
    expect(await read()).toEqual(a);
  });

  test("r3-enclave-02: the snapshot belongs to a fixed UTC hour, not to the bot's first read", async () => {
    const { env, m, read, setT } = await linked(D0 + 30 * DAY, D0 + 15 * HOUR + 50 * 60_000);
    expect((await read()).positions).toBe("none");
    env.runner.master(m)!.posByVenue = { "hl-tradexyz": { NVDA: 1 } };
    setT(D0 + 16 * HOUR + 60_000);
    expect((await read()).positions).toBe("1-3");
  });
});
