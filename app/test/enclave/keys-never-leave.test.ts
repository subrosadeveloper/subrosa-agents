// R1: no API response, log line, replay entry, data file or error message contains private key bytes; no route
// returns them; KeyVault and its signers expose no getter. Drives every route, then greps all output and every file
// in the data dir for every key generated in the test (hex, 0x-hex and base64 forms).
import { afterAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { buildApi, sealTokenHashes } from "../../src/enclave/api";
import { sha256Hex } from "../../src/enclave/canon";
import { DevSealer } from "../../src/enclave/sealer-dev";
import { KeyVault, REPORTER_PATH } from "../../src/enclave/vault";
import { fromUtf8 } from "../../src/enclave/sealer";
import { addMaster, makeEnv, newUser, signed, testDir, TEST_REGION, withPeer, holdKey } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0);
const OP = "op-token-for-test", BOT = "bot-token-for-test";

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? filesUnder(p) : [p]; });
}

const captured: string[] = [];
const orig = { log: console.log, error: console.error, warn: console.warn };
for (const k of ["log", "error", "warn"] as const) console[k] = (...a: unknown[]) => { captured.push(a.map(String).join(" ")); };
afterAll(() => Object.assign(console, orig));

describe("R1 keys never leave", () => {
  test("every route, every log line, every file, every error", async () => {
    const dir = testDir("keys");
    const sealer = new DevSealer(dir);
    const env = await makeEnv({ sealer, dir, persist: true });
    await sealTokenHashes(sealer, { operator: sha256Hex(OP).slice(2), bot: sha256Hex(BOT).slice(2) });
    const outputs: string[] = [];
    let now = T0;
    const app = withPeer(buildApi({ vault: env.vault, runner: env.runner, sealer, network: "testnet", version: "t", composeHash: async () => "dev",
      confirm: env.poster, now: () => now, region: TEST_REGION }));
    const hit = async (r: Response | Promise<Response>) => { const x = await r; const t = await x.text(); outputs.push(t); return { status: x.status, json: () => JSON.parse(t) }; };
    const u = newUser();
    const base = `/v1/masters/${u.address}`;
    const s = (method: string, path: string, body?: unknown) => hit(signed(app, u, method, path, body, { ts: now++ }));

    await hit(app.fetch(new Request("http://e/v1/health")));
    const reqKey = Buffer.alloc(32, 0x4b);
    for (const venue of ["hl-tradexyz", "hl-kinetiq", "hl-core"]) {
      const made = await s("POST", `${base}/agents`, { venue });
      expect(made.status).toBe(200);
      const td = made.json().typedData; // RC3: the approval must really be signed by the master before it is relayed
      const signature = td ? await u.signTypedData(td) : `0x${"11".repeat(65)}`;
      expect((await s("POST", `${base}/agents/active`, { ticket: made.json().ticket, signature, reqKey: `0x${reqKey.toString("hex")}` })).status).toBe(200);
      holdKey(u.address, reqKey); // an owner from here on: the next calls carry the MAC
    }
    await s("POST", `${base}/agents`, { venue: "nope" });
    expect((await s("POST", `${base}/mandate`, { template: "quiet-dip", params: { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" } })).status).toBe(200);
    await s("POST", `${base}/mandate`, { template: "quiet-dip", params: { bad: 1 } });
    await s("GET", `${base}/status`);
    const code = (await s("POST", `${base}/tg-link`, {})).json().code;
    const bot = (method: string, path: string, body?: unknown) => hit(app.fetch(new Request(`http://e${path}`, { method, headers: { authorization: `Bearer ${BOT}` }, body: body ? JSON.stringify(body) : undefined })));
    const linkId = (await bot("POST", "/v1/links/redeem", { code })).json().linkId;
    expect((await bot("GET", `/v1/links/${linkId}/status`)).status).toBe(200);
    await hit(app.fetch(new Request("http://e/v1/admin/kill", { method: "POST", headers: { authorization: `Bearer ${OP}` }, body: JSON.stringify({ scope: "global", on: true }) })));
    await hit(app.fetch(new Request("http://e/v1/admin/kill", { method: "POST", headers: { authorization: `Bearer ${OP}` }, body: JSON.stringify({ scope: "global", on: false }) })));
    await hit(app.fetch(new Request("http://e/v1/keys/export")));
    await hit(app.fetch(new Request(`http://e${base}/agents/key`)));
    // run the pipeline (this master's agents plus a second one) so the replay log and adapters see the signers
    const m2 = await addMaster(env, now, "quiet-dip", { watchlist: ["NVDA", "TSLA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" }, "hl-kinetiq");
    env.feeds.snap = { prices: { NVDA: 90, TSLA: 90 }, highs20d: { NVDA: 100, TSLA: 100 }, stockExposureUsd: {} };
    for (let i = 0; i < 20; i++) await env.runner.tick(T0 + i * 60_000);
    // force an internal error: the 500 body must be generic
    const broken = withPeer(buildApi({ vault: env.vault, runner: { ...env.runner, master: () => { throw new Error(`boom ${fromUtf8(new Uint8Array([1]))}`); } } as unknown as typeof env.runner,
      sealer, network: "testnet", version: "t", composeHash: async () => "", confirm: env.poster, now: () => now, region: TEST_REGION }));
    const e = await hit(signed(broken, u, "GET", `${base}/status`, undefined, { ts: now++ }));
    expect(e.status).toBe(500);
    expect(e.json()).toEqual({ error: "internal" });
    await bot("DELETE", `/v1/links/${linkId}`);

    // collect every secret generated in the test, straight from the sealed store
    const secrets: string[] = [];
    // agent keys are derived, not sealed: take each one a seat names, the root they come from, and the request keys
    const st = env.vault.seats;
    for (const m of [u.address.toLowerCase(), m2]) for (const r of env.vault.records(m)) secrets.push(st.agentKey(m, r.venue, r.seq).toString("hex"));
    expect(secrets.length).toBeGreaterThanOrEqual(4);
    secrets.push(Buffer.from(await sealer.deriveKey("agent-root/v1")).toString("hex"), reqKey.toString("hex"), st.get(m2)!.reqKey.toString("hex"));
    expect(filesUnder(join(dir, "sealed")).some((f) => f.includes("key__"))).toBe(false); // no key blob exists at all
    secrets.push(Buffer.from(await sealer.deriveKey(REPORTER_PATH)).toString("hex"));
    for (const p of ["seal/v1", "replay/v1", "slice-seed/v1"]) secrets.push(Buffer.from(await sealer.deriveKey(p)).toString("hex"));
    secrets.push(readFileSync(join(dir, "dev-root.key")).toString("hex"));
    const forms = secrets.flatMap((h) => [h, h.toUpperCase(), Buffer.from(h, "hex").toString("base64"), Buffer.from(h, "hex").toString("base64url")]);

    // replay entries in clear, plus every data file raw (except the dev root itself)
    const day = "2026-11-17";
    const plain = (await env.log.verified(day)).map((x) => JSON.stringify(x));
    const files = filesUnder(dir).filter((f) => !f.endsWith("dev-root.key")).map((f) => readFileSync(f).toString("latin1"));
    const vaultDump = [JSON.stringify(env.vault), JSON.stringify(await env.vault.signer(u.address, "hl-tradexyz", now)), JSON.stringify(await env.vault.signer(m2, "hl-kinetiq", now)),
      JSON.stringify(await env.vault.reporter()), String(Object.keys(await env.vault.signer(u.address, "hl-tradexyz", now)))];
    const haystacks = [...outputs, ...env.logLines, ...captured, ...plain, ...files, ...vaultDump];
    expect(plain.length).toBeGreaterThan(3);
    for (const f of forms) for (const h of haystacks) if (h.includes(f)) throw new Error(`key material leaked (form length ${f.length})`);

    // no getter: no method or property on the vault or signers that names key bytes
    const surface = [...Object.getOwnPropertyNames(KeyVault.prototype), ...Object.keys(await env.vault.signer(u.address, "hl-tradexyz", now)), ...Object.keys(await env.vault.reporter())];
    for (const name of surface) expect(name).not.toMatch(/private|secret|seed|export|bytes|raw/i);
  });
});
