import { describe, it, expect } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadDeployments, deploymentAddress } from "../src/deployments";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "subrosa-dep-"));
const lower = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
fs.writeFileSync(path.join(dir, "99901.json"), JSON.stringify({ chainId: 99901, addresses: { USDC: lower } }));
fs.writeFileSync(path.join(dir, "99801.json"), JSON.stringify({ chainId: 1, addresses: { USDC: lower } }));

describe("deployments", () => {
  it("throws DEPLOYMENT_MISSING for an unknown chain", () => {
    expect(() => loadDeployments(999999, dir)).toThrow(/DEPLOYMENT_MISSING/);
    expect(() => loadDeployments(999999)).toThrow(/DEPLOYMENT_MISSING/);
  });
  it("returns checksummed addresses", () => {
    const a = loadDeployments(99901, dir).USDC;
    expect(a).toBe("0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168");
    expect(deploymentAddress(99901, "USDC", dir)).toBe(a);
  });
  it("throws for a name that is not deployed, and for a file naming another chain", () => {
    expect(() => deploymentAddress(99901, "Nope", dir)).toThrow(/DEPLOYMENT_MISSING/);
    expect(() => loadDeployments(99801, dir)).toThrow(/DEPLOYMENT_INVALID/);
  });
});
