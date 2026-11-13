// IND9-1 (rescore 9 on 6ff4cc0): POST /agents for arcus stored and sealed the body's accountIndex before anything
// checked it, so a free master could make each pending record as large as the body (8 KB sealed, ~200 KB of heap).
// After the fix a bad accountIndex is refused 400 before any record, key or count, and the vault refuses it too.
import { expect, test } from "bun:test";
import { buildApi } from "../../src/enclave/api";
import { sha256Hex } from "../../src/enclave/canon";
import { DEFAULT_LIMITS } from "../../src/enclave/limits";
import { makeEnv, newUser, TEST_REGION, TEST_T0 } from "./helpers";

const junk = (() => { const a: unknown[] = []; while (JSON.stringify(a).length < DEFAULT_LIMITS.bodyMaxBytes - 200) a.push({}); return a; })();

async function setup() {
  const t = TEST_T0;
  const env: any = await makeEnv();
  const api = buildApi({ logLine: () => {}, vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", poster: env.poster, now: () => t, region: TEST_REGION, schedule: () => {}, allowedVenues: ["hl-tradexyz", "arcus"] } as any);
  let n = 0;
  const agents = async (u: ReturnType<typeof newUser>, body: Record<string, unknown>) => {
    const raw = JSON.stringify(body), full = `/v1/masters/${u.address.toLowerCase()}/agents`;
    const sig = await u.signMessage({ message: `POST\n${full}\n${sha256Hex(raw)}\n${t}` });
    const ip = `2001:db8:${(n++).toString(16)}::1`;
    return (await api.fetch(new Request(`http://enclave${full}`, { method: "POST", body: raw, headers: { "content-type": "application/json", "content-length": String(raw.length), "x-subrosa-ts": String(t), "x-subrosa-sig": sig } }), { requestIP: () => ({ address: ip }) })).status;
  };
  return { env, agents, t };
}

test("IND9-1: a bad arcus accountIndex is refused 400 and nothing is stored or sealed", async () => {
  const { env, agents } = await setup();
  for (const bad of [junk, 10, 255, -1, 1.5, "1", null, {}, [1]]) {
    const u = newUser();
    expect(await agents(u, { venue: "arcus", accountIndex: bad })).toBe(400);
    expect(env.vault.pendingRecord(u.address, "arcus")).toBeUndefined();
    expect(env.vault.record(u.address, "arcus")).toBeUndefined();
  }
  expect(env.vault.stats().pending).toBe(0);
  let sealed = 0;
  for (const k of (env.sealer as any).blobs.keys() as Iterable<string>) if (k.startsWith("vault/m/")) sealed++;
  expect(sealed).toBe(0);
});

test("control: accountIndex 0, 1, 9 and the default are accepted; other venues ignore the field as before", async () => {
  const { env, agents } = await setup();
  for (const ok of [0, 1, 9, undefined]) {
    const u = newUser();
    expect(await agents(u, ok === undefined ? { venue: "arcus" } : { venue: "arcus", accountIndex: ok })).toBe(200);
    expect(env.vault.pendingRecord(u.address, "arcus")?.accountIndex).toBe(ok ?? 1);
  }
  expect(await agents(newUser(), { venue: "hl-tradexyz" })).toBe(200);
});

test("the vault itself refuses a bad accountIndex (defence in depth)", async () => {
  const { env, t } = await setup();
  const u = newUser();
  for (const bad of [junk, 10, 255, -1, 1.5, "1"]) await expect(env.vault.newEd25519Agent(u.address.toLowerCase(), "arcus", t, bad as any)).rejects.toThrow();
  expect(env.vault.stats().pending).toBe(0);
});
