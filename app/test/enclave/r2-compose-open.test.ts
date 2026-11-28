// D67 (was r2-enclave-03): no country is blocked. This boots the enclave with exactly the environment the shipped
// compose file hands the container (docker compose config when Docker is up, else the same ${KEY:-default}
// interpolation in-process), plus the image's own ENV line, and asks for agent keys from any country header.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { start } from "../../src/enclave/main";
import { newUser, testDir } from "./helpers";
import type { PrivateKeyAccount } from "viem/accounts";
import { sha256Hex } from "../../src/enclave/canon";

const APP = join(import.meta.dir, "../..");
const sh = (cmd: string[], env: Record<string, string>) => { const p = Bun.spawnSync(cmd, { cwd: APP, stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env } }); return { code: p.exitCode, out: p.stdout.toString() }; };
const hasDocker = sh(["sh", "-c", "command -v docker && docker version --format '{{.Server.Version}}'"], {}).code === 0;

/** The `environment:` block of the enclave service as the container sees it, for these deploy values. */
function composeEnv(deploy: Record<string, string>): Record<string, string> {
  if (hasDocker) {
    const r = sh(["docker", "compose", "-f", "compose.yaml", "config", "--format", "json"], deploy);
    if (r.code === 0) return JSON.parse(r.out).services.enclave.environment ?? {};
  }
  const doc = Bun.YAML.parse(readFileSync(join(APP, "compose.yaml"), "utf8")) as any;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(doc.services.enclave.environment as Record<string, string>)) {
    out[k] = String(v).replace(/\$\{([A-Z0-9_]+)(?::-([^}]*))?\}/g, (_m, key, def) => deploy[key] || def || "");
  }
  return out;
}
/** The Dockerfile's ENV line, with the test-only swaps a host run needs (dev sealer, temp data dir, free port). */
function imageEnv(port: number): Record<string, string> {
  const df = readFileSync(join(APP, "Dockerfile"), "utf8");
  const line = df.match(/^ENV (.+)$/m)![1];
  const env = Object.fromEntries(line.split(/\s+/).map((kv) => kv.split("=") as [string, string]));
  return { ...env, NODE_ENV: "test", ENCLAVE_SEALER: "dev", ENCLAVE_DATA_DIR: testDir("compose-open"), ENCLAVE_HOST: "127.0.0.1", ENCLAVE_PORT: String(port) };
}

async function agents(port: number, u: PrivateKeyAccount, country?: string) {
  const path = `/v1/masters/${u.address}/agents`, body = JSON.stringify({ venue: "hl-tradexyz" }), ts = Date.now();
  const sig = await u.signMessage({ message: `POST\n${path}\n${sha256Hex(body)}\n${ts}` });
  const h: Record<string, string> = { "content-type": "application/json", "x-subrosa-ts": String(ts), "x-subrosa-sig": sig };
  if (country) h["cf-ipcountry"] = country;
  return fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", body, headers: h });
}

describe("D67 the shipped compose has no region gate", () => {
  test("d67: the compose environment forwards no region or country key", () => {
    const env = composeEnv({ REGION_MODE: "header", REGION_TRUSTED_PROXIES: "10.0.0.2", REGION_CLOSED: "1" });
    expect(Object.keys(env).filter((k) => /REGION|COUNTRY|DBIP/.test(k))).toEqual([]);
    expect(readFileSync(join(APP, "compose.yaml"), "utf8")).not.toMatch(/region|country/i);
  }, 60_000);

  test("d67: boots from the shipped compose env with no deploy values and serves agent keys from any country", async () => {
    const port = 48200 + Math.floor(Math.random() * 50);
    const env = { ...composeEnv({}), ...imageEnv(port), ENCLAVE_JOBS: "api" };
    const svc = await start(env);
    try {
      for (const c of ["DE", "US", "KP", "XX", "T1", undefined]) expect((await agents(port, newUser(), c)).status, c ?? "no header").toBe(200);
    } finally { svc.stop(); }
  }, 60_000);
});
