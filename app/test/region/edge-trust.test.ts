// D84: the Phala gateway URLs are public, so a caller can reach the enclave without the box Caddy and forge
// CF-IPCountry or X-Forwarded-For. With ENCLAVE_EDGE_SECRET_SHA256 set the enclave trusts those headers only when the
// request carries x-subrosa-edge whose sha256 matches; otherwise the country is unknown and new risk is refused.
// Reduce-only, status and link routes (the enclave's only owner paths; exits never touch it) stay ungated.
import { describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { buildApi } from "../../src/enclave/api";
import { sha256Hex } from "../../src/enclave/canon";
import { loadConfig } from "../../src/enclave/config";
import { start } from "../../src/enclave/main";
import { clientIp } from "../../src/enclave/limits";
import { EDGE_HEADER, edgeCheck } from "../../src/edge";
import { countryFrom, type RegionConfig } from "../../src/region";
import { DAY, activateAgent, makeEnv, newUser, pendingAgent, signed, testClock, testDir, withPeer } from "../enclave/helpers";

const SECRET = randomBytes(32).toString("hex"); // fresh per run, as make-edge-secret.sh does on the box
const HASH = createHash("sha256").update(SECRET).digest("hex");
const GATEWAY = "10.0.0.1";
const edge = edgeCheck(HASH)!;
const req = (h: Record<string, string>) => new Request("http://enclave/", { headers: h });

describe("D84 edge secret: unit", () => {
  test("header mode: a forged country without the edge header is unknown; with it, trusted", () => {
    const o = { peerIp: GATEWAY, trustedProxies: [GATEWAY], edge };
    expect(countryFrom(req({ "cf-ipcountry": "DE" }), "header", o)).toBeUndefined();
    expect(countryFrom(req({ "cf-ipcountry": "DE", [EDGE_HEADER]: "wrong" }), "header", o)).toBeUndefined();
    expect(countryFrom(req({ "cf-ipcountry": "DE", [EDGE_HEADER]: "" }), "header", o)).toBeUndefined();
    expect(countryFrom(req({ "cf-ipcountry": "DE", [EDGE_HEADER]: HASH }), "header", o)).toBeUndefined(); // the hash is not the secret
    expect(countryFrom(req({ "cf-ipcountry": "DE", [EDGE_HEADER]: SECRET }), "header", o)).toBe("DE");
  });

  test("db mode: X-Forwarded-For from the gateway is read only with the edge header", () => {
    const o = { peerIp: GATEWAY, trustedProxies: [GATEWAY], edge, lookup: (ip: string) => ({ "1.1.1.1": "DE" } as Record<string, string>)[ip] };
    expect(countryFrom(req({ "x-forwarded-for": "1.1.1.1" }), "db", o)).toBeUndefined();
    expect(countryFrom(req({ "x-forwarded-for": "1.1.1.1", [EDGE_HEADER]: SECRET }), "db", o)).toBe("DE");
  });

  test("rate-limit address: X-Forwarded-For is read only with the edge header, else the gateway's own bucket", () => {
    const r = req({ "x-forwarded-for": "203.0.113.9" });
    expect(clientIp(r, GATEWAY, [GATEWAY], edge)).toBe(GATEWAY);
    expect(clientIp(req({ "x-forwarded-for": "203.0.113.9", [EDGE_HEADER]: SECRET }), GATEWAY, [GATEWAY], edge)).toBe("203.0.113.9");
    expect(clientIp(r, GATEWAY, [GATEWAY])).toBe("203.0.113.9"); // no hash configured: unchanged (dev and fork)
  });

  test("edgeCheck: unset is no check; a malformed hash is refused", () => {
    expect(edgeCheck(undefined)).toBeUndefined();
    expect(() => edgeCheck("ABC")).toThrow(/64 lowercase hex/);
  });
});

/** Adds headers to every request, as the gateway hands them to the enclave. */
const withHeaders = (app: { fetch: (r: Request) => Response | Promise<Response> }, h: Record<string, string>) => ({
  fetch: (r: Request) => { const hh = new Headers(r.headers); for (const [k, v] of Object.entries(h)) hh.set(k, v); return app.fetch(new Request(r, { headers: hh })); },
});

async function gated(extra: Record<string, string>) {
  const env = await makeEnv();
  const region: RegionConfig = { mode: "header", trustedProxies: [GATEWAY], edge };
  const inner = withPeer(buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", confirm: env.poster, now: testClock, region }), GATEWAY);
  return { env, app: withHeaders(inner, { "cf-ipcountry": "DE", ...extra }) };
}

describe("D84 edge secret: the enclave api", () => {
  test("a forged allowed country without the edge header cannot open a seat (403, nothing posted)", async () => {
    const { app, env } = await gated({});
    const u = newUser();
    const r = await signed(app, u, "POST", `/v1/masters/${u.address}/agents`, { venue: "hl-tradexyz" });
    expect(r.status).toBe(403);
    expect(env.poster.calls).toBe(0);
    expect(env.vault.seats.get(u.address.toLowerCase())).toBeFalsy();
  });

  test("the launch probe: an unsigned POST straight to the gateway with a forged country answers the region 403", async () => {
    const { app } = await gated({});
    const r = await app.fetch(new Request(`http://enclave/v1/masters/0x${"00".repeat(20)}/agents`, { method: "POST", body: JSON.stringify({ venue: "hl-tradexyz" }), headers: { "content-type": "application/json" } }));
    expect(r.status).toBe(403);
    expect(((await r.json()) as { allowed?: boolean }).allowed).toBe(false);
  });

  test("with the edge header the same request passes the gate", async () => {
    const { app } = await gated({ [EDGE_HEADER]: SECRET });
    const u = newUser();
    expect((await signed(app, u, "POST", `/v1/masters/${u.address}/agents`, { venue: "hl-tradexyz" })).status).toBe(200);
  });

  test("without the edge header reduce-only, status and tg-link still work (never gated)", async () => {
    const { app, env } = await gated({});
    const u = newUser();
    const m = u.address.toLowerCase();
    await pendingAgent(env, m, "hl-tradexyz", testClock() - 1000);
    await activateAgent(env, m, "hl-tradexyz", testClock() + 30 * DAY);
    const base = `/v1/masters/${u.address}`;
    expect((await signed(app, u, "POST", `${base}/reduce-only`, { on: true })).status).toBe(200);
    expect((await signed(app, u, "GET", `${base}/status`)).status).toBe(200);
    expect((await signed(app, u, "POST", `${base}/tg-link`, {})).status).toBe(200);
  });
});

describe("D84 edge secret: boot", () => {
  const BASE = { NODE_ENV: "test", ENCLAVE_SEALER: "dev", ENCLAVE_VENUES: "hl-tradexyz", REGION_CLOSED: "1",
    ENCLAVE_MAINNET_PROOFS_JSON: JSON.stringify({ "hl-tradexyz": "VERIFIED" }) };
  test("mainnet refuses to boot without ENCLAVE_EDGE_SECRET_SHA256; boots with it", () => {
    const dir = testDir("edge-mainnet");
    expect(() => loadConfig({ ...BASE, NET: "mainnet", ENCLAVE_DATA_DIR: dir })).toThrow(/ENCLAVE_EDGE_SECRET_SHA256/);
    expect(loadConfig({ ...BASE, NET: "mainnet", ENCLAVE_DATA_DIR: dir, ENCLAVE_EDGE_SECRET_SHA256: HASH }).ENCLAVE_EDGE_SECRET_SHA256).toBe(HASH);
    expect(loadConfig({ ...BASE, NET: "testnet", ENCLAVE_DATA_DIR: dir }).NET).toBe("testnet"); // dev and fork runs
  });

  test("a malformed hash is refused by name, its value never echoed", () => {
    const bad = "Z".repeat(64);
    let msg = "";
    try { loadConfig({ ...BASE, NET: "testnet", ENCLAVE_DATA_DIR: testDir("edge-bad"), ENCLAVE_EDGE_SECRET_SHA256: bad }); } catch (e) { msg = (e as Error).message; }
    expect(msg).toMatch(/ENCLAVE_EDGE_SECRET_SHA256/);
    expect(msg).not.toContain(bad);
  });

  test("a booted enclave gates on the edge header end to end, and no output holds the secret or its hash", async () => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const lines: string[] = [];
    const orig = { log: console.log, error: console.error, warn: console.warn };
    const grab = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
    console.log = grab; console.error = grab; console.warn = grab;
    let svc: Awaited<ReturnType<typeof start>> | null = null;
    try {
      svc = await start({ NET: "testnet", NODE_ENV: "test", ENCLAVE_SEALER: "dev", ENCLAVE_DATA_DIR: testDir("edge-boot"), ENCLAVE_HOST: "127.0.0.1",
        ENCLAVE_PORT: String(port), ENCLAVE_VENUES: "hl-tradexyz", ENCLAVE_JOBS: "api", REGION_MODE: "header", REGION_TRUSTED_PROXIES: "127.0.0.1",
        REGION_COUNTRY_HEADER: "CF-IPCountry", ENCLAVE_EDGE_SECRET_SHA256: HASH });
      const ask = async (h: Record<string, string>) => {
        const u = newUser(), path = `/v1/masters/${u.address}/agents`, body = JSON.stringify({ venue: "hl-tradexyz" }), ts = Date.now();
        const sig = await u.signMessage({ message: `POST\n${path}\n${sha256Hex(body)}\n${ts}` });
        const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", body, headers: { "content-type": "application/json", "cf-ipcountry": "DE", "x-subrosa-ts": String(ts), "x-subrosa-sig": sig, ...h } });
        lines.push(await r.text());
        return r.status;
      };
      expect(await ask({})).toBe(403);
      expect(await ask({ [EDGE_HEADER]: "not-the-secret" })).toBe(403);
      expect(await ask({ [EDGE_HEADER]: SECRET })).toBe(200);
    } finally {
      svc?.stop();
      console.log = orig.log; console.error = orig.error; console.warn = orig.warn;
    }
    const all = lines.join("\n");
    expect(all).not.toContain(SECRET);
    expect(all).not.toContain(HASH);
  }, 60_000);
});
