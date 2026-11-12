// The enclave wiring: off by default (fail-closed, no network), and its switch passes the enclave's strict env check.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../../src/enclave/config";
import { enclaveFeeds } from "../../src/prices";

describe("enclave wiring", () => {
  test("without PRICES_FEED=live no feed starts: the runner keeps its no-prices default", () => {
    const r = enclaveFeeds({}, "testnet", { append: async () => { throw new Error("must not log"); } }, () => 0);
    expect(r.feeds).toBeUndefined();
    r.stop();
  });
  test("the example env keys are accepted by the enclave config (no unknown ENCLAVE_* key)", () => {
    const ex = Object.fromEntries(readFileSync(join(import.meta.dir, "../../env/prices.env.example"), "utf8").split("\n")
      .filter((l) => /^[A-Z_]+=/.test(l)).map((l) => l.split("=") as [string, string]));
    expect(ex.PRICES_FEED).toBe("live");
    expect(() => loadConfig({ NET: "testnet", ENCLAVE_DATA_DIR: "/nonexistent-dir-for-test", ENCLAVE_SEALER: "dev", ENCLAVE_VENUES: "hl-tradexyz", ...ex })).not.toThrow();
  });
});
