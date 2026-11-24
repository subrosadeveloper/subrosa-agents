// Todo 29 gap 6: the services answer the web app on its own origin through an explicit allow-list from validated
// config; never `*`; a foreign origin gets no Access-Control-Allow-Origin; preflights are answered before any auth.
import { describe, expect, test } from "bun:test";
import { cors, parseCorsOrigins } from "../../src/cors";
import { regionApp } from "../../src/region/index";
import { statementsApi } from "../../src/statements/http";
import { loadConfig } from "../../src/enclave/config";
import { parseEnv } from "../../src/relayer/env";
import { makeEnv, TEST_REGION } from "../enclave/helpers";
import { buildApi } from "../../src/enclave/api";
import { Hono } from "hono";
import { createRelayer } from "../../src/relayer/service";

const WEB = "https://app.example.org";
const EVIL = "https://evil.example.net";
const preflight = (path: string, origin: string, headers = "content-type,x-subrosa-ts,x-subrosa-sig,x-subrosa-mac") =>
  new Request(`http://svc${path}`, { method: "OPTIONS", headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": headers } });

describe("todo 29 gap 6: CORS allow-list", () => {
  test("config: a list of exact origins; `*`, null, paths, plain http off localhost and junk are refused", () => {
    expect(parseCorsOrigins(`${WEB}, http://127.0.0.1:5173,http://localhost:4173`)).toEqual([WEB, "http://127.0.0.1:5173", "http://localhost:4173"]);
    expect(parseCorsOrigins(undefined)).toEqual([]);
    expect(parseCorsOrigins("")).toEqual([]);
    for (const bad of ["*", "null", `${WEB}/app`, "http://app.example.org", "app.example.org", `${WEB},*`]) expect(() => parseCorsOrigins(bad)).toThrow();
  });

  test("the enclave: preflight on a signed route answered for the web origin, before auth; a foreign origin gets nothing", async () => {
    const env = await makeEnv();
    const app = buildApi({ vault: env.vault, runner: env.runner, sealer: env.sealer, network: "testnet", version: "t", composeHash: async () => "dev", confirm: env.poster, now: () => Date.now(), region: TEST_REGION, corsOrigins: [WEB] });
    const path = "/v1/masters/0x00000000000000000000000000000000000b0b01/agents";
    const ok = await app.fetch(preflight(path, WEB));
    expect(ok.status).toBe(204);
    expect(ok.headers.get("access-control-allow-origin")).toBe(WEB);
    expect(ok.headers.get("access-control-allow-headers")).toMatch(/x-subrosa-mac/);
    expect(ok.headers.get("access-control-allow-credentials")).toBeNull();
    const bad = await app.fetch(preflight(path, EVIL));
    expect(bad.headers.get("access-control-allow-origin")).toBeNull();
    const get = await app.fetch(new Request("http://svc/v1/health", { headers: { origin: EVIL } }));
    expect(get.headers.get("access-control-allow-origin")).toBeNull();
    const mine = await app.fetch(new Request("http://svc/v1/health", { headers: { origin: WEB } }));
    expect(mine.headers.get("access-control-allow-origin")).toBe(WEB);
    expect(mine.headers.get("vary")).toMatch(/Origin/i);
  });

  test("region and statements carry the same allow-list", async () => {
    const apps = [regionApp({ mode: "header", trustedProxies: [], header: "cf-ipcountry", corsOrigins: [WEB] }),
      statementsApi({ store: { latestPosted: async () => 0 } as never, bookId: ("0x" + "11".repeat(32)) as `0x${string}`, accessLog: () => {}, corsOrigins: [WEB] })];
    for (const [i, app] of apps.entries()) {
      const path = i === 0 ? "/v1/region" : "/v1/epochs/latest";
      const mine = await app.fetch(new Request(`http://svc${path}`, { headers: { origin: WEB } }));
      expect(mine.headers.get("access-control-allow-origin")).toBe(WEB);
      const theirs = await app.fetch(new Request(`http://svc${path}`, { headers: { origin: EVIL } }));
      expect(theirs.headers.get("access-control-allow-origin")).toBeNull();
    }
  });

  test("the relayer: preflight on /v1/relay answered for the web origin only", async () => {
    const r = createRelayer({ rpcUrl: "http://127.0.0.1:9", chainId: 31337, factory: "0x0000000000000000000000000000000000000001", maxFeeWei: 1n,
      region: { mode: "header", trustedProxies: [] }, corsOrigins: [WEB] });
    try {
      const ok = await r.app.fetch(preflight("/v1/relay", WEB, "content-type"));
      expect(ok.status).toBe(204);
      expect(ok.headers.get("access-control-allow-origin")).toBe(WEB);
      const bad = await r.app.fetch(preflight("/v1/relay", EVIL, "content-type"));
      expect(bad.headers.get("access-control-allow-origin")).toBeNull();
    } finally { (r as { stop?: () => void }).stop?.(); }
  });

  test("the middleware never answers `*`, even with no list", async () => {
    const app = new Hono().use("*", cors([])).get("/x", (c) => c.text("x"));
    const r = await app.fetch(new Request("http://svc/x", { headers: { origin: WEB } }));
    expect(r.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("each service reads its list from validated config", () => {
    expect(loadConfig({ NET: "testnet", ENCLAVE_DATA_DIR: "/tmp/x", ENCLAVE_SEALER: "dev", ENCLAVE_VENUES: "hl-tradexyz", ENCLAVE_CORS_ORIGINS: WEB }).ENCLAVE_CORS_ORIGINS).toEqual([WEB]);
    expect(() => loadConfig({ NET: "testnet", ENCLAVE_DATA_DIR: "/tmp/x", ENCLAVE_SEALER: "dev", ENCLAVE_VENUES: "hl-tradexyz", ENCLAVE_CORS_ORIGINS: "*" })).toThrow();
    const base = { RELAYER_RPC_URL: "http://127.0.0.1:8545", CHAIN_ID: "31337", MAX_FEE_GWEI: "1" };
    expect(parseEnv({ ...base, RELAYER_CORS_ORIGINS: WEB }).RELAYER_CORS_ORIGINS).toEqual([WEB]);
    expect(() => parseEnv({ ...base, RELAYER_CORS_ORIGINS: "*" })).toThrow();
  });
});
