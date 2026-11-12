// R9: an unsigned, expired (> 60 s), replayed (same signature twice) or wrong-master request gets 401 and changes nothing.
import { describe, expect, test } from "bun:test";
import { api, makeEnv, newUser, signed } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0);
const body = { template: "quiet-dip", params: { watchlist: ["NVDA"], dipPct: 5, weeklyLimitUsd: 500, venue: "hl-tradexyz" } };

async function setup() {
  const env = await makeEnv();
  const app = api(env, () => T0);
  const u = newUser();
  // RC3: a mandate is kept only for a master with an activated agent
  await env.vault.newEvmAgent(u.address.toLowerCase(), "hl-tradexyz", T0 - 1000);
  await env.vault.activate(u.address.toLowerCase(), "hl-tradexyz", T0 + 30 * 86_400_000);
  return { env, app, u, path: `/v1/masters/${u.address}/mandate` };
}
const untouched = (env: Awaited<ReturnType<typeof makeEnv>>, addr: string) => {
  expect(env.runner.master(addr)?.mandate ?? null).toBeNull();
  expect(env.vault.records(addr).length).toBe(1); // only the agent set up above
};

describe("R9 auth", () => {
  test("a good signature works once", async () => {
    const { env, app, u, path } = await setup();
    const r = await signed(app, u, "POST", path, body, { ts: T0 });
    expect(r.status).toBe(200);
    expect((await r.json()).mandateHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(env.runner.master(u.address)!.mandate).not.toBeNull();
  });

  test("unsigned", async () => {
    const { env, app, u, path } = await setup();
    const r = await app.fetch(new Request(`http://enclave${path}`, { method: "POST", body: JSON.stringify(body) }));
    expect(r.status).toBe(401);
    untouched(env, u.address);
  });

  test("expired: older or newer than 60 s", async () => {
    const { env, app, u, path } = await setup();
    expect((await signed(app, u, "POST", path, body, { ts: T0 - 60_001 })).status).toBe(401);
    expect((await signed(app, u, "POST", path, body, { ts: T0 + 60_001 })).status).toBe(401);
    untouched(env, u.address);
  });

  test("replayed: the same signature twice", async () => {
    const { env, app, u, path } = await setup();
    const sig = await u.signMessage({ message: `POST\n${path}\n${(await import("../../src/enclave/canon")).sha256Hex(JSON.stringify(body))}\n${T0}` });
    expect((await signed(app, u, "POST", path, body, { ts: T0, sig })).status).toBe(200);
    const hash = env.runner.master(u.address)!.mandate!.hash;
    await env.runner.setMandate(u.address, { ...env.runner.master(u.address)!.mandate!, hash: "0x01" as `0x${string}` });
    expect((await signed(app, u, "POST", path, body, { ts: T0, sig })).status).toBe(401);
    expect(env.runner.master(u.address)!.mandate!.hash).toBe("0x01");
    expect(hash).not.toBe("0x01");
  });

  test("wrong master: signed by someone else", async () => {
    const { env, app, u, path } = await setup();
    const other = newUser();
    expect((await signed(app, other, "POST", path, body, { ts: T0 })).status).toBe(401);
    expect((await signed(app, other, "POST", `/v1/masters/${u.address}/agents`, { venue: "hl-tradexyz" }, { ts: T0 })).status).toBe(401);
    expect((await signed(app, other, "POST", `/v1/masters/${u.address}/reduce-only`, {}, { ts: T0 })).status).toBe(401);
    expect((await signed(app, other, "GET", `/v1/masters/${u.address}/status`, undefined, { ts: T0 })).status).toBe(401);
    untouched(env, u.address);
  });

  test("signature over a different body or path does not verify", async () => {
    const { env, app, u, path } = await setup();
    const sig = await u.signMessage({ message: `POST\n${path}\n${(await import("../../src/enclave/canon")).sha256Hex("{}")}\n${T0}` });
    expect((await signed(app, u, "POST", path, body, { ts: T0, sig })).status).toBe(401);
    const sig2 = await u.signMessage({ message: `POST\n/v1/masters/${u.address}/reduce-only\n${(await import("../../src/enclave/canon")).sha256Hex(JSON.stringify(body))}\n${T0}` });
    expect((await signed(app, u, "POST", path, body, { ts: T0, sig: sig2 })).status).toBe(401);
    untouched(env, u.address);
  });

  test("bad master id and malformed signature", async () => {
    const { app, u } = await setup();
    expect((await signed(app, u, "POST", `/v1/masters/not-an-address/mandate`, body, { ts: T0 })).status).toBe(401);
    expect((await signed(app, u, "POST", `/v1/masters/${u.address}/mandate`, body, { ts: T0, sig: "0x1234" })).status).toBe(401);
  });

  test("bot and operator routes refuse a missing token", async () => {
    const { app } = await setup();
    expect((await app.fetch(new Request("http://enclave/v1/links/abc/status"))).status).toBe(401);
    expect((await app.fetch(new Request("http://enclave/v1/admin/kill", { method: "POST", body: "{}" }))).status).toBe(401);
  });
});
