// D83 (2026-12-01): statements run in the CVM, so the Phala gateway must reach the reporter's HTTP API and the trading
// enclave's API: each publishes its own port (the gateway serves https://<app_id>-<port>.<gateway>), and the reporter
// listens on every interface of its container (its config defaults to 127.0.0.1, which no published port reaches).
// The keeper publishes nothing. Ports and the bind address are literals, never taken from the host env.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadStatementsConfig } from "../../src/statements/config";

const APP = join(import.meta.dir, "../..");
const compose = (Bun as unknown as { YAML: { parse(s: string): any } }).YAML.parse(readFileSync(join(APP, "compose.yaml"), "utf8"));
const svc = (name: string) => compose.services[name];
const BASE = {
  STATEMENTS_RPC_URL: "https://rpc.example", STATEMENTS_CHAIN_ID: "99901", STATEMENTS_BOOK_ID: `0x${"1".repeat(64)}`,
  STATEMENTS_BOOK_OPENED: "2026-12-02", STATEMENTS_DATA_DIR: "/data", STATEMENTS_SEALER: "dstack",
  STATEMENTS_DATABASE_URL: "postgres://db.example/statements",
};

describe("D83: the gateway reaches the enclave api and the reporter, never the keeper", () => {
  test("the trading enclave publishes 8787, its ENCLAVE_PORT", () => {
    expect(svc("enclave").ports).toEqual(["8787:8787"]);
    expect(svc("enclave").environment.ENCLAVE_PORT).toBe("8787");
  });

  test("the reporter publishes 8790 and binds 0.0.0.0 there, as literals", () => {
    expect(svc("reporter").ports).toEqual(["8790:8790"]);
    expect(svc("reporter").environment.STATEMENTS_PORT).toBe("8790");
    expect(svc("reporter").environment.STATEMENTS_HOST).toBe("0.0.0.0");
  });

  test("the statements config reads those literals (a default of 127.0.0.1 would be unreachable)", () => {
    expect(loadStatementsConfig(BASE).STATEMENTS_HOST).toBe("127.0.0.1");
    const env = svc("reporter").environment as Record<string, string>;
    const c = loadStatementsConfig({ ...BASE, STATEMENTS_HOST: env.STATEMENTS_HOST, STATEMENTS_PORT: env.STATEMENTS_PORT });
    expect(c.STATEMENTS_HOST).toBe("0.0.0.0");
    expect(c.STATEMENTS_PORT).toBe(8790);
  });

  test("the keeper publishes no port and exposes nothing", () => {
    expect(svc("keeper").ports).toBeUndefined();
    expect(svc("keeper").expose).toBeUndefined();
    expect(svc("keeper").network_mode).toBeUndefined();
  });

  test("no service runs on the host network, and only the two expected ports are published", () => {
    const all = Object.values(compose.services).flatMap((s: any) => s.ports ?? []);
    expect(all.sort()).toEqual(["8787:8787", "8790:8790"]);
    for (const s of Object.values(compose.services) as any[]) expect(s.network_mode).toBeUndefined();
  });
});
