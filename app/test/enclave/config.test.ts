// R12: config is validated at start (zod): unknown env keys, unknown venue ids or job names refuse to start with the
// name printed.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../../src/enclave/config";
import { DevSealer } from "../../src/enclave/sealer-dev";
import { testDir } from "./helpers";

const ok = { NET: "testnet", ENCLAVE_DATA_DIR: "/data", ENCLAVE_SEALER: "dev", ENCLAVE_VENUES: "hl-tradexyz" };

describe("R12 config", () => {
  test("a minimal good config loads with defaults", () => {
    const c = loadConfig(ok);
    expect(c.ENCLAVE_PORT).toBe(8787);
    expect(c.ENCLAVE_JOBS).toEqual(["api", "runner"]);
  });
  test("unknown env key is refused by name", () => {
    expect(() => loadConfig({ ...ok, ENCLAVE_PROT: "1" })).toThrow(/unknown env key ENCLAVE_PROT/);
  });
  test("unknown venue id is refused by name", () => {
    expect(() => loadConfig({ ...ok, ENCLAVE_VENUES: "hl-tradexyz,binance" })).toThrow(/unknown venue id "binance"/);
  });
  test("unknown job name is refused by name", () => {
    expect(() => loadConfig({ ...ok, ENCLAVE_JOBS: "api,mining" })).toThrow(/unknown job name "mining"/);
  });
  test("missing or bad required keys name the key", () => {
    expect(() => loadConfig({ ...ok, NET: undefined })).toThrow(/NET/);
    expect(() => loadConfig({ ...ok, NET: "devnet" })).toThrow(/NET/);
    expect(() => loadConfig({ ...ok, ENCLAVE_PORT: "99999" })).toThrow(/ENCLAVE_PORT/);
    expect(() => loadConfig({ ...ok, ENCLAVE_OPERATOR_TOKEN_SHA256: "plain-token" })).toThrow(/ENCLAVE_OPERATOR_TOKEN_SHA256/);
  });
  test("dev sealer refused in production, by config and by the class", () => {
    expect(() => loadConfig({ ...ok, NODE_ENV: "production" })).toThrow(/ENCLAVE_SEALER=dev/);
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try { expect(() => new DevSealer(testDir("cfg"))).toThrow(/production/); } finally { process.env.NODE_ENV = prev; }
  });
  test("the shipped env example loads", () => {
    const env: Record<string, string> = {};
    for (const l of readFileSync(join(import.meta.dir, "../../env/enclave.env.example"), "utf8").split("\n")) {
      const m = /^([A-Z_0-9]+)=(.*)$/.exec(l.trim());
      if (m) env[m[1]] = m[2];
    }
    expect(loadConfig({ NET: "testnet", ...env }).ENCLAVE_SEALER).toBe("dev");
  });
});
