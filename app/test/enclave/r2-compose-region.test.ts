// r2-r2_enclave-03: the shipped compose forwards the REGION_* deploy values. This boots the enclave with exactly the
// environment the compose file hands the container (docker compose config when Docker is up, else the same
// ${KEY:-default} interpolation in-process), plus the image's own ENV line, and asks the region gate a real question.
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
  return { ...env, NODE_ENV: "test", ENCLAVE_SEALER: "dev", ENCLAVE_DATA_DIR: testDir("compose-region"), ENCLAVE_HOST: "127.0.0.1", ENCLAVE_PORT: String(port) };
}

async function agents(port: number, u: PrivateKeyAccount, country: string) {
  const path = `/v1/masters/${u.address}/agents`, body = JSON.stringify({ venue: "hl-tradexyz" }), ts = Date.now();
  const sig = await u.signMessage({ message: `POST\n${path}\n${sha256Hex(body)}\n${ts}` });
  return fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", body, headers: { "content-type": "application/json", "cf-ipcountry": country, "x-subrosa-ts": String(ts), "x-subrosa-sig": sig } });
}

describe("r2-r2_enclave-03 compose forwards the region settings", () => {
  test("r2-enclave-03: the compose environment lists every REGION_* key the enclave reads", () => {
    const env = composeEnv({ REGION_TRUSTED_PROXIES: "10.0.0.2", REGION_COUNTRY_HEADER: "CF-IPCountry" });
    expect(env.REGION_TRUSTED_PROXIES).toBe("10.0.0.2");
    expect(env.REGION_COUNTRY_HEADER).toBe("CF-IPCountry");
    for (const k of ["REGION_MODE", "REGION_DBIP_CSV", "REGION_CLOSED"]) expect(Object.keys(env)).toContain(k);
  }, 60_000);

  test("r2-enclave-03: boots from the shipped compose env and gives a correct region answer, not a blanket 403", async () => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    // the deploy value names the front proxy; on a host run the peer is loopback
    const env = { ...composeEnv({ REGION_TRUSTED_PROXIES: "127.0.0.1", REGION_COUNTRY_HEADER: "CF-IPCountry" }), ...imageEnv(port), ENCLAVE_JOBS: "api" };
    const svc = await start(env);
    try {
      expect((await agents(port, newUser(), "DE")).status).toBe(200);
      expect((await agents(port, newUser(), "US")).status).toBe(403);
    } finally { svc.stop(); }
  }, 60_000);

  test("r2-enclave-03: with no region deploy values the enclave refuses to boot instead of refusing everyone", async () => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const env = { ...composeEnv({}), ...imageEnv(port), ENCLAVE_JOBS: "api" };
    await expect(start(env)).rejects.toThrow(/region gate closed to everyone/);
    const port2 = port === 39999 ? 20000 : port + 1; // a fresh port: the refused boot above may still hold the first
    await expect(start({ ...env, ...imageEnv(port2), REGION_CLOSED: "1" }).then((s) => { s.stop(); return "up"; })).resolves.toBe("up");
  }, 60_000);
});
