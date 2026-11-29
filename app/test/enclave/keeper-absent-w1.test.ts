// P-G-02 (port review r1): the W1.5 keeper key is defined but unused in W1. This boots the real entry point (start(),
// dev sealer), runs a runner tick and calls every enclave route once, and checks that nothing asked for the keeper key
// (KeyVault.keeper or a deriveKey("keeper/v1")) and that no answer carries the keeper address. A source scan keeps any
// new caller out of the W1 runtime.
import { afterAll, expect, spyOn, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { start } from "../../src/enclave/main";
import { KEEPER_PATH, KeyVault, keeperSigner } from "../../src/enclave/vault";
import { DevSealer } from "../../src/enclave/sealer-dev";
import { newUser, testDir } from "./helpers";
import { sha256Hex } from "../../src/enclave/canon";

const SRC = join(import.meta.dir, "../../src");
const paths: string[] = [];
const keeperCalls = spyOn(KeyVault.prototype, "keeper");
const origDerive = DevSealer.prototype.deriveKey;
const deriveSpy = spyOn(DevSealer.prototype, "deriveKey").mockImplementation(function (this: DevSealer, p: string) { paths.push(p); return origDerive.call(this, p); });
afterAll(() => { keeperCalls.mockRestore(); deriveSpy.mockRestore(); });

test("start(), a tick and every route never touch the keeper key", async () => {
  const dir = testDir("keeper-absent");
  const svc = await start({ NET: "testnet", ENCLAVE_PORT: "49210", ENCLAVE_HOST: "127.0.0.1", ENCLAVE_DATA_DIR: dir, ENCLAVE_SEALER: "dev", ENCLAVE_VENUES: "hl-tradexyz,hl-kinetiq", ENCLAVE_JOBS: "api", REGION_MODE: "header", REGION_TRUSTED_PROXIES: "127.0.0.1" });
  const bodies: string[] = [];
  try {
    await svc.runner.tick(Date.now());
    const u = newUser(), m = `/v1/masters/${u.address}`;
    const call = async (method: string, path: string, body?: unknown) => {
      const b = body === undefined ? "" : JSON.stringify(body), ts = Date.now();
      const sig = await u.signMessage({ message: `${method}\n${path}\n${sha256Hex(b)}\n${ts}` });
      const res = await svc.app.fetch(new Request(`http://127.0.0.1${path}`, { method, body: body === undefined ? undefined : b,
        headers: { "content-type": "application/json", "cf-ipcountry": "DE", "x-subrosa-ts": String(ts), "x-subrosa-sig": sig, authorization: "Bearer x" } }));
      bodies.push(await res.text());
      expect(res.status).toBeLessThan(500);
    };
    await call("GET", "/v1/health");
    await call("POST", `${m}/agents`, { venue: "hl-tradexyz" });
    await call("POST", `${m}/agents/active`, { ticket: "x", signature: `0x${"11".repeat(65)}`, reqKey: `0x${"22".repeat(32)}` });
    await call("POST", `${m}/mandate`, { kind: "quiet-dip" });
    await call("POST", `${m}/reduce-only`, {});
    await call("GET", `${m}/status`);
    await call("POST", `${m}/tg-link`, {});
    await call("POST", "/v1/links/redeem", { code: "x" });
    await call("GET", "/v1/links/abc/status");
    await call("DELETE", "/v1/links/abc");
    await call("POST", "/v1/admin/kill", { global: false });
    await svc.runner.tick(Date.now());
  } finally { svc.stop(); }
  expect(keeperCalls).not.toHaveBeenCalled();
  expect(paths.length).toBeGreaterThan(0); // the spy saw the enclave's own derivations
  expect(paths).not.toContain(KEEPER_PATH);
  // no answer carries the keeper address (derived here, after the run, from the same dev root)
  const keep = await keeperSigner(new DevSealer(dir) as never);
  for (const b of bodies) expect(b.toLowerCase()).not.toContain(keep.address.toLowerCase().slice(2));
});

test("no W1 source outside vault.ts reads the keeper key", () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : []; });
  // allowed: vault.ts (defines it), keyroles.ts (refuses it to the other containers) and bin/keeper.ts (the keeper
  // container's own entrypoint, which holds the key apart from the trading and reporter containers)
  const own = [join("enclave", "vault.ts"), join("enclave", "keyroles.ts"), join("bin", "keeper.ts")];
  const hits = walk(SRC).filter((p) => !own.some((o) => p.endsWith(o)))
    .filter((p) => /\.keeper\(|keeperSigner\(|KEEPER_PATH|["'`]keeper\/v1["'`]/.test(readFileSync(p, "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*)/.test(l)).join("\n")));
  expect(hits).toEqual([]);
});
