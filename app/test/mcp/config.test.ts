// Keyless refusal, public-mode-only, pin == deployment record, and the error list == the forge artifacts.
import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import { ConfigError, loadConfig } from "../../src/mcp/config";
import { CHAINS, PINNED, pinnedDeployment } from "../../src/mcp/pin";
import { ERRORS_ABI } from "../../src/mcp/abi";

const BASE = { MCP_PUBLIC: "1", MCP_DEPLOYED_SHA: "abcdef1" };
const refuses = (env: Record<string, string>, variable: string) => {
  try { loadConfig(env); } catch (e) {
    expect(e).toBeInstanceOf(ConfigError);
    expect((e as ConfigError).variable).toBe(variable);
    for (const v of Object.values(env)) if (v.length > 8) expect((e as Error).message).not.toContain(v);
    return;
  }
  throw new Error(`expected a refusal naming ${variable}`);
};

describe("keyless refusal", () => {
  const KEY = "0x" + "ab".repeat(32);
  test.each([
    ["AGENT_PRIVATE_KEY", KEY], ["RELAYER_KEYSTORE", "/etc/subrosa/relayer.json"], ["RELAYER_PASSWORD_FILE", "/run/pw"],
    ["MNEMONIC", "test test test test test test test test test test test junk"], ["KEEPER_SECRET", "s3cretvalue1"],
    ["SOME_UNRELATED_NAME", KEY], ["MCP_PK", "x"], ["SIGNER_KEY", "abc"],
  ])("refuses %s and names only the variable", (name, value) => refuses({ ...BASE, [name]: value }, name));
  test("an empty key variable is not key material", () => { expect(loadConfig({ ...BASE, AGENT_PRIVATE_KEY: "" }).chainId).toBe(99901); });
  test("only the public mode is built", () => {
    refuses({ MCP_DEPLOYED_SHA: "abcdef1" }, "MCP_PUBLIC");
    refuses({ MCP_PUBLIC: "0" }, "MCP_PUBLIC");
  });
  test("defaults: 127.0.0.1:3102, chain 99901, 60 a minute, loopback trusted proxies, the public endpoint", () => {
    const c = loadConfig(BASE);
    expect(c).toMatchObject({ host: "127.0.0.1", port: 3102, chainId: 99901, ratePerMinute: 60, trustedProxies: ["127.0.0.1", "::1"],
      publicUrl: "https://mcp.subrosa-agents.com/mcp", rpcUrl: "https://rpc.elysium.kinetiq.xyz", sha: "abcdef1" });
  });
  test("a dev deployment file is refused off the local chain, so the hosted chain always uses the pin", () => {
    refuses({ ...BASE, MCP_DEV_DEPLOYMENT_FILE: "/tmp/x.json" }, "MCP_DEV_DEPLOYMENT_FILE");
    const c = loadConfig({ ...BASE, MCP_CHAIN_ID: "31337", MCP_DEV_DEPLOYMENT_FILE: new URL("../../deployments/31337.json", import.meta.url).pathname });
    expect(c.deployment?.AgentVaultFactory).toMatch(/^0x/);
  });
  test("bad values name the variable", () => { refuses({ ...BASE, MCP_HTTP_PORT: "99999" }, "MCP_HTTP_PORT"); refuses({ ...BASE, MCP_RPC_URL: "ftp://x" }, "MCP_RPC_URL"); });
});

describe("pinned deployment", () => {
  const recordUrl = new URL("../../deployments/99901.json", import.meta.url);
  test("the 99901 pin equals app/deployments/99901.json (empty until the record exists)", () => {
    if (fs.existsSync(recordUrl)) {
      const rec = JSON.parse(fs.readFileSync(recordUrl, "utf8"));
      expect(rec.chainId).toBe(99901);
      expect({ ...PINNED[99901] }).toEqual(rec.addresses);
    } else {
      expect(PINNED[99901]).toEqual({});
      expect(pinnedDeployment(99901)).toBeNull();
      expect(loadConfig(BASE).deployment).toBeNull();
    }
  });
  test("an incomplete pin counts as not deployed", () => {
    expect(pinnedDeployment(99901, { 99901: { AgentVaultFactory: "0x0000000000000000000000000000000000000001" } })).toBeNull();
  });
  test("the stated USDC equals the deploy config for 99901", () => {
    const cfg = JSON.parse(fs.readFileSync(new URL("../../../contracts/script/config/99901.json", import.meta.url), "utf8"));
    expect(CHAINS[99901]!.usdc).toBe(cfg.usdc);
  });
});

describe("error names", () => {
  test("every custom error of the vault, factory, registry, board and libraries is decodable", () => {
    const out = new URL("../../../contracts/out/", import.meta.url).pathname;
    const want = new Set<string>();
    for (const n of ["AgentVault", "AgentVaultFactory", "AgentRegistry", "ReceiptBoard", "SafeTransferLib"]) {
      const f = `${out}${n}.sol/${n}.json`;
      if (!fs.existsSync(f)) continue;
      for (const x of JSON.parse(fs.readFileSync(f, "utf8")).abi) if (x.type === "error" && x.inputs.length === 0) want.add(x.name);
    }
    expect(want.size).toBeGreaterThan(20);
    const have = new Set(ERRORS_ABI.map((e) => e.name));
    for (const n of want) expect(have.has(n) ? n : `missing ${n}`).toBe(n);
  });
});

// The live server answers tools/list with every tool makeTools builds; the README's count and name list must match it
// (the smoke plan and hosting runbook said 9 after two prepare tools were added: crypto-agent-mcp section 9).
describe("README tool count", () => {
  test("README says the same number of tools as makeTools builds and names each one", async () => {
    const { makeTools } = await import("../../src/mcp/tools");
    const names = makeTools({ cfg: loadConfig(BASE) }).map((t) => t.name);
    const readme = fs.readFileSync(new URL("../../../README.md", import.meta.url), "utf8");
    const m = readme.match(/^- (\d+) tools \(`sbr_`/m);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBe(names.length);
    for (const n of names) expect(readme).toContain("`" + n + "`");
  });
});
