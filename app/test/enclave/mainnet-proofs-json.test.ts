// B (2026-12-01): the agent-cannot-withdraw proofs can arrive inline in ENCLAVE_MAINNET_PROOFS_JSON (sealed by the
// Phala encrypted env), because nothing can place a file inside the CVM (read-only root, sealed /data). The file path
// stays an option; on mainnet exactly one of the two must be set. Both are validated strictly: a JSON object whose keys
// are known venue ids only and whose values are exactly "VERIFIED".
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../../src/enclave/config";
import { testDir } from "./helpers";
import { AGENT_VENUES } from "../../src/enclave/vault";

// D84: a mainnet enclave also needs the edge secret hash; set here so these tests reach the proofs guard
const base = (dir: string) => ({ NET: "mainnet", ENCLAVE_DATA_DIR: dir, ENCLAVE_SEALER: "dstack", ENCLAVE_VENUES: "hl-tradexyz,hl-kinetiq", ENCLAVE_EDGE_SECRET_SHA256: "ab".repeat(32) });
const OK = JSON.stringify({ "hl-tradexyz": "VERIFIED", "hl-kinetiq": "VERIFIED" });

describe("mainnet proofs as inline JSON", () => {
  test("inline JSON naming every enabled venue VERIFIED: starts", () => {
    expect(loadConfig({ ...base(testDir("pj")), ENCLAVE_MAINNET_PROOFS_JSON: OK }).NET).toBe("mainnet");
  });
  test("both the path and the inline JSON: refused; neither: refused naming both keys", () => {
    const dir = testDir("pj"), f = join(dir, "proofs.json");
    writeFileSync(f, OK);
    expect(() => loadConfig({ ...base(dir), ENCLAVE_MAINNET_PROOFS: f, ENCLAVE_MAINNET_PROOFS_JSON: OK })).toThrow(/not both/);
    expect(() => loadConfig(base(dir))).toThrow(/ENCLAVE_MAINNET_PROOFS_JSON/);
  });
  test("strict: an unknown venue id, a value other than exactly VERIFIED, a non-object or bad JSON is refused", () => {
    const dir = testDir("pj");
    const bad = [
      JSON.stringify({ "hl-tradexyz": "VERIFIED", "hl-kinetiq": "VERIFIED", "hl-unknown": "VERIFIED" }),
      JSON.stringify({ "hl-tradexyz": "VERIFIED", "hl-kinetiq": "verified" }),
      JSON.stringify({ "hl-tradexyz": "VERIFIED", "hl-kinetiq": true }),
      JSON.stringify(["hl-tradexyz", "hl-kinetiq"]),
      JSON.stringify(null),
      "{not json",
    ];
    for (const j of bad) expect(() => loadConfig({ ...base(dir), ENCLAVE_MAINNET_PROOFS_JSON: j })).toThrow(/mainnet/);
    // one enabled venue missing
    expect(() => loadConfig({ ...base(dir), ENCLAVE_MAINNET_PROOFS_JSON: JSON.stringify({ "hl-tradexyz": "VERIFIED" }) })).toThrow(/venue hl-kinetiq/);
  });
  test("the same strict rules apply to the file", () => {
    const dir = testDir("pj"), f = join(dir, "proofs.json");
    writeFileSync(f, JSON.stringify({ "hl-tradexyz": "VERIFIED", "hl-kinetiq": "VERIFIED", extra: "VERIFIED" }));
    expect(() => loadConfig({ ...base(dir), ENCLAVE_MAINNET_PROOFS: f })).toThrow(/unknown venue/);
  });
  test("testnet ignores both", () => {
    expect(loadConfig({ ...base(testDir("pj")), NET: "testnet" }).NET).toBe("testnet");
  });
  test("phala-deploy.sh checks the inline JSON against the same venue ids", () => {
    const sh = readFileSync(join(import.meta.dir, "../../scripts/deploy/phala-deploy.sh"), "utf8");
    expect(sh.match(/^PROOF_VENUES="([^"]*)"$/m)?.[1].split(" ").sort()).toEqual([...AGENT_VENUES].sort());
  });
});
