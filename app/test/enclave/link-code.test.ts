// Telegram link codes: 10 characters from an unambiguous alphabet, valid 10 minutes, one use.
import { describe, expect, test } from "bun:test";
import { buildApi, LINK_CODE_ALPHABET, LINK_CODE_LEN, LINK_CODE_MS, sealTokenHashes } from "../../src/enclave/api";
import { sha256Hex } from "../../src/enclave/canon";
import { makeEnv, newUser, signed, TEST_REGION, activateAgent, pendingAgent } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0), BOT = "bot-token-for-test";

async function setup() {
  const env = await makeEnv();
  await sealTokenHashes(env.sealer, { bot: sha256Hex(BOT).slice(2) });
  let t = T0;
  const app = buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "test", composeHash: async () => "dev-unmeasured", confirm: env.poster, now: () => t, region: TEST_REGION });
  let n = 0; // a distinct timestamp per request, so the replay guard sees distinct signatures
  // r2-enclave-06: a code needs an active agent and each master holds one live code, so each mint is a fresh master
  const mint = async (): Promise<string> => {
    const u = newUser();
    await pendingAgent(env, u.address, "hl-tradexyz", T0 - 1000);
    await activateAgent(env, u.address, "hl-tradexyz", T0 + 30 * 86_400_000);
    return (await (await signed(app, u, "POST", `/v1/masters/${u.address}/tg-link`, {}, { ts: t - 30_000 + ++n })).json()).code;
  };
  const redeem = (code: string) => app.fetch(new Request("http://enclave/v1/links/redeem", { method: "POST", body: JSON.stringify({ code }), headers: { authorization: `Bearer ${BOT}`, "content-type": "application/json" } }));
  return { mint, redeem, setT: (n: number) => { t = n; } };
}

describe("link code", () => {
  test("length and alphabet", async () => {
    const { mint } = await setup();
    expect(LINK_CODE_ALPHABET).not.toMatch(/[0O1Il]/);
    expect(new Set(LINK_CODE_ALPHABET).size).toBe(LINK_CODE_ALPHABET.length);
    const seen = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const c = await mint();
      expect(c.length).toBe(LINK_CODE_LEN);
      expect(c).toMatch(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{10}$/);
      seen.add(c);
    }
    expect(seen.size).toBe(40);
  });
  test("one-time use", async () => {
    const { mint, redeem } = await setup();
    const c = await mint();
    const first = await redeem(c);
    expect(first.status).toBe(200);
    expect((await first.json()).linkId).toMatch(/^[0-9a-f]{32}$/);
    expect((await redeem(c)).status).toBe(400);
  });
  test("expiry: good at 10 minutes, refused after", async () => {
    const { mint, redeem, setT } = await setup();
    const a = await mint(), b = await mint();
    setT(T0 + LINK_CODE_MS);
    expect((await redeem(a)).status).toBe(200);
    setT(T0 + LINK_CODE_MS + 1);
    expect((await redeem(b)).status).toBe(400);
  });
});
