// Launch gaps from the Phala dry run (2026-12-01): the measured compose forwards each deploy key to the one container
// that reads it, and nowhere else. ENCLAVE_MAINNET_PROOFS and ENCLAVE_CORS_ORIGINS reach the trading enclave only (a
// NET=mainnet enclave refuses to boot without the proofs file, config.ts mainnetGuard; the site's origins must be
// allowed or every browser call fails), the weekly book keys reach the reporter only. app-compose.json (what dstack
// measures) must list the same keys in allowed_envs, or the sealed env cannot set them.
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../../src/enclave/config";
import { loadStatementsConfig } from "../../src/statements/config";
import { statementsApi } from "../../src/statements/http";
import { testDir } from "./helpers";

const APP = join(import.meta.dir, "../..");
const compose = (Bun as unknown as { YAML: { parse(s: string): any } }).YAML.parse(readFileSync(join(APP, "compose.yaml"), "utf8"));
const manifest = JSON.parse(readFileSync(join(APP, "app-compose.json"), "utf8")) as { allowed_envs: string[]; docker_compose_file: string };
const env = (svc: string): Record<string, string> => compose.services[svc].environment ?? {};
// the image ENV the Dockerfile sets (compose.test.ts pins it): NODE_ENV=production ENCLAVE_SEALER=dstack ENCLAVE_DATA_DIR=/data
const IMAGE_ENV = { NODE_ENV: "production", ENCLAVE_SEALER: "dstack" };
const SITE = ["https://subrosa-agents.com", "https://www.subrosa-agents.com"];
const EDGE = { ENCLAVE_EDGE_SECRET_SHA256: "ab".repeat(32) }; // D84: a mainnet enclave refuses to boot without it

/** What docker compose gives the container for a host env: `${KEY:-default}` resolved, literals kept, "" when unset. */
function resolve(svc: string, host: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env(svc))) {
    out[k] = String(v).replace(/\$\{([A-Z0-9_]+)(?::-([^}]*))?\}/g, (_m, key: string, def?: string) => (host[key] ? host[key] : def ?? ""));
  }
  return out;
}

const OWNERS: Record<string, string> = {
  ENCLAVE_MAINNET_PROOFS: "enclave",
  ENCLAVE_MAINNET_PROOFS_JSON: "enclave",
  ENCLAVE_CORS_ORIGINS: "enclave",
  ENCLAVE_EDGE_SECRET_SHA256: "enclave",
  STATEMENTS_CORS_ORIGINS: "reporter",
  STATEMENTS_WEEKLY_BOOK_ID: "reporter",
  STATEMENTS_WEEKLY_BOOK_OPENED: "reporter",
};

describe("launch gaps: each deploy key reaches its own container only", () => {
  for (const [key, owner] of Object.entries(OWNERS)) {
    test(`${key} is forwarded to ${owner} only, and dstack allows it`, () => {
      expect(env(owner)[key]).toMatch(new RegExp(`^\\$\\{${key}(:-[^}]*)?\\}$`));
      for (const other of Object.keys(compose.services).filter((s) => s !== owner)) expect(env(other)[key]).toBeUndefined();
      expect(manifest.allowed_envs).toContain(key);
    });
  }

  test("app-compose.json embeds the compose byte for byte (re-run app-compose.sh after an edit)", () => {
    expect(manifest.docker_compose_file).toBe(readFileSync(join(APP, "compose.yaml"), "utf8"));
  });

  test("CORS: with nothing set the enclave allows exactly the site's two origins; never *", () => {
    const c = loadConfig({ ...IMAGE_ENV, ...resolve("enclave", {}), ENCLAVE_DATA_DIR: testDir("cors-compose"), REGION_CLOSED: "1" });
    expect([...c.ENCLAVE_CORS_ORIGINS].sort()).toEqual([...SITE].sort());
  });

  test("mainnet: the compose carries the proofs path, so a NET=mainnet enclave boots with every venue VERIFIED", () => {
    const dir = testDir("mainnet-compose");
    const f = join(dir, "proofs.json");
    writeFileSync(f, JSON.stringify({ "hl-tradexyz": "VERIFIED", "hl-kinetiq": "VERIFIED" }));
    const host = { NET: "mainnet", ENCLAVE_MAINNET_PROOFS: f, ...EDGE };
    const c = loadConfig({ ...IMAGE_ENV, ...resolve("enclave", host), ENCLAVE_DATA_DIR: dir, REGION_CLOSED: "1" });
    expect(c.NET).toBe("mainnet");
    expect(c.ENCLAVE_MAINNET_PROOFS).toBe(f);
    // unset on the host: still refused (the guard is not weakened by the forward)
    expect(() => loadConfig({ ...IMAGE_ENV, ...resolve("enclave", { NET: "mainnet", ...EDGE }), ENCLAVE_DATA_DIR: dir, REGION_CLOSED: "1" })).toThrow(/ENCLAVE_MAINNET_PROOFS/);
  });
  test("mainnet: the inline proofs (sealed env) reach the trading enclave and it boots; path and inline together are refused", () => {
    const dir = testDir("mainnet-compose-json");
    const j = JSON.stringify({ "hl-tradexyz": "VERIFIED", "hl-kinetiq": "VERIFIED" });
    const c = loadConfig({ ...IMAGE_ENV, ...resolve("enclave", { NET: "mainnet", ENCLAVE_MAINNET_PROOFS_JSON: j, ...EDGE }), ENCLAVE_DATA_DIR: dir, REGION_CLOSED: "1" });
    expect(c.NET).toBe("mainnet");
    const f = join(dir, "proofs.json");
    writeFileSync(f, j);
    expect(() => loadConfig({ ...IMAGE_ENV, ...resolve("enclave", { NET: "mainnet", ENCLAVE_MAINNET_PROOFS: f, ENCLAVE_MAINNET_PROOFS_JSON: j, ...EDGE }), ENCLAVE_DATA_DIR: dir, REGION_CLOSED: "1" })).toThrow(/not both/);
  });

  test("D84: the edge hash reaches the trading enclave; a NET=mainnet enclave without it refuses to boot", () => {
    const dir = testDir("edge-compose");
    const j = JSON.stringify({ "hl-tradexyz": "VERIFIED", "hl-kinetiq": "VERIFIED" });
    const c = loadConfig({ ...IMAGE_ENV, ...resolve("enclave", { NET: "mainnet", ENCLAVE_MAINNET_PROOFS_JSON: j, ...EDGE }), ENCLAVE_DATA_DIR: dir, REGION_CLOSED: "1" });
    expect(c.ENCLAVE_EDGE_SECRET_SHA256).toBe(EDGE.ENCLAVE_EDGE_SECRET_SHA256);
    expect(() => loadConfig({ ...IMAGE_ENV, ...resolve("enclave", { NET: "mainnet", ENCLAVE_MAINNET_PROOFS_JSON: j }), ENCLAVE_DATA_DIR: dir, REGION_CLOSED: "1" })).toThrow(/ENCLAVE_EDGE_SECRET_SHA256/);
  });

  test("D84 statements CORS: with nothing set the reporter allows exactly the site's two origins; a preflight from the site passes, another origin is refused", async () => {
    const host = { STATEMENTS_RPC_URL: "https://rpc.example", STATEMENTS_CHAIN_ID: "99901", STATEMENTS_BOOK_ID: `0x${"11".repeat(32)}`,
      STATEMENTS_BOOK_OPENED: "2026-12-02", STATEMENTS_DATABASE_URL: "postgres://u@db/x" };
    const c = loadStatementsConfig({ ...IMAGE_ENV, ...resolve("reporter", host) });
    expect([...(c.STATEMENTS_CORS_ORIGINS ?? [])].sort()).toEqual([...SITE].sort());
    expect(String(env("reporter").STATEMENTS_CORS_ORIGINS)).not.toContain("*");
    const app = statementsApi({ store: { latestPosted: async () => 0 } as never, bookId: c.STATEMENTS_BOOK_ID as `0x${string}`, accessLog: () => {}, corsOrigins: c.STATEMENTS_CORS_ORIGINS });
    const pre = (origin: string, method = "GET") => app.fetch(new Request("http://reporter/v1/epochs/latest", { method: "OPTIONS", headers: { origin, "access-control-request-method": method, "access-control-request-headers": "content-type" } }));
    for (const o of SITE) {
      for (const m of ["GET", "POST"]) {
        const r = await pre(o, m);
        expect(r.status).toBe(204);
        expect(r.headers.get("access-control-allow-origin")).toBe(o);
      }
    }
    for (const o of ["https://evil.example", "https://subrosa-agents.com.evil.example", "http://subrosa-agents.com", "null"]) {
      const r = await pre(o);
      expect(r.status).toBe(403);
      expect(r.headers.get("access-control-allow-origin")).toBeNull();
    }
    const got = await app.fetch(new Request("http://reporter/v1/epochs/latest", { headers: { origin: "https://evil.example" } }));
    expect(got.headers.get("access-control-allow-origin")).toBeNull();
  });
});
