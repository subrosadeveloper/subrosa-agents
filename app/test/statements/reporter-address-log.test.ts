// Launch stage 1 (enclave first, then receipt books): the reporter address is derived inside the CVM and must reach the
// owner before any book exists. start() logs `statements reporter=<address>` right after deriving it, before the
// deployments file, the RPC or the database are read, so the line is there even while the service refuses to start.
import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DevSealer } from "../../src/enclave/sealer-dev";
import { reporterSigner } from "../../src/enclave/vault";
import { start } from "../../src/statements/main";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test("start() logs the derived reporter address before it refuses (no deployments file here)", async () => {
  const data = mkdtempSync(join(tmpdir(), "rep-log-")); dirs.push(data);
  const empty = mkdtempSync(join(tmpdir(), "rep-dep-")); dirs.push(empty);
  const env = {
    ENCLAVE_KEY_ROLE: "reporter", STATEMENTS_SEALER: "dev", STATEMENTS_DATA_DIR: data,
    STATEMENTS_RPC_URL: "http://127.0.0.1:9", STATEMENTS_CHAIN_ID: "99901",
    STATEMENTS_BOOK_ID: `0x${"0".repeat(63)}1`, STATEMENTS_BOOK_OPENED: "2026-12-07",
    STATEMENTS_DATABASE_URL: "postgres://u@127.0.0.1:9/x", STATEMENTS_DEPLOYMENTS_DIR: empty,
  };
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    await expect(start(env, [])).rejects.toThrow(/no deployment file for chain 99901/);
    const want = (await reporterSigner(new DevSealer(data))).address;
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines).toContain(`statements reporter=${want}`);
    // only the 20-byte address: no 32-byte hex (a key or seed) in any line
    expect(lines.join("\n")).not.toMatch(/[0-9a-fA-F]{64}/);
  } finally { log.mockRestore(); }
});
