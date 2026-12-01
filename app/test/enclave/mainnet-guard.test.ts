// R11: the service refuses to start with NET=mainnet for a venue whose agent-cannot-withdraw proof is not recorded as
// VERIFIED in the integrator's flag file.
import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../../src/enclave/config";
import { testDir } from "./helpers";

// D84: a mainnet enclave also needs the edge secret hash; set here so these tests reach the proofs guard
const base = (dir: string) => ({ NET: "mainnet", ENCLAVE_DATA_DIR: dir, ENCLAVE_SEALER: "dstack", ENCLAVE_VENUES: "hl-tradexyz,hl-kinetiq", ENCLAVE_EDGE_SECRET_SHA256: "ab".repeat(32) });

describe("R11 mainnet guard", () => {
  test("no flag file: refused", () => {
    const dir = testDir("guard");
    expect(() => loadConfig(base(dir))).toThrow(/ENCLAVE_MAINNET_PROOFS/);
    expect(() => loadConfig({ ...base(dir), ENCLAVE_MAINNET_PROOFS: join(dir, "missing.json") })).toThrow(/not found/);
  });

  test("one venue not VERIFIED: refused, naming that venue", () => {
    const dir = testDir("guard");
    const f = join(dir, "proofs.json");
    writeFileSync(f, JSON.stringify({ "hl-tradexyz": "VERIFIED", "hl-kinetiq": "PENDING" }));
    expect(() => loadConfig({ ...base(dir), ENCLAVE_MAINNET_PROOFS: f })).toThrow(/venue hl-kinetiq/);
    writeFileSync(f, JSON.stringify({ "hl-tradexyz": "verified" }));
    expect(() => loadConfig({ ...base(dir), ENCLAVE_MAINNET_PROOFS: f })).toThrow(/venue hl-tradexyz/);
    writeFileSync(f, "not json");
    expect(() => loadConfig({ ...base(dir), ENCLAVE_MAINNET_PROOFS: f })).toThrow(/not JSON/);
  });

  test("every enabled venue VERIFIED: starts; testnet never needs the file", () => {
    const dir = testDir("guard");
    const f = join(dir, "proofs.json");
    writeFileSync(f, JSON.stringify({ "hl-tradexyz": "VERIFIED", "hl-kinetiq": "VERIFIED" }));
    expect(loadConfig({ ...base(dir), ENCLAVE_MAINNET_PROOFS: f }).NET).toBe("mainnet");
    expect(loadConfig({ ...base(dir), NET: "testnet" }).NET).toBe("testnet");
  });

  test("the entry point exits non-zero on a refused mainnet start", async () => {
    const dir = testDir("guard");
    const p = Bun.spawn([process.execPath, join(import.meta.dir, "../../src/bin/enclave.ts")], { env: { PATH: process.env.PATH!, ...base(dir) }, stdout: "pipe", stderr: "pipe" });
    expect(await p.exited).toBe(1);
    expect(await new Response(p.stderr).text()).toMatch(/refusing to start: .*ENCLAVE_MAINNET_PROOFS/);
  });
});
