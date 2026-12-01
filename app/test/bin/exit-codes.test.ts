// A refused configuration exits EXIT_CONFIG (78) so systemd keeps the unit stopped; a crash exits 1 and is restarted.
// Before this, refusals exited 1, the same as a crash, so a crashed relayer stayed down and every exit had to be
// self-submitted (delta review 2026-11-29, DR3-3).
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { EXIT_CONFIG } from "../../src/config";

const APP = join(import.meta.dir, "..", "..");
const BUN = process.execPath;
const run = (bin: string, extra: Record<string, string> = {}) =>
  Bun.spawnSync([BUN, `src/bin/${bin}.ts`], { cwd: APP, env: { PATH: "/usr/bin:/bin", HOME: "/tmp", ...extra }, timeout: 30_000 });

describe("refused configuration exits 78", () => {
  test("EXIT_CONFIG is 78", () => expect(EXIT_CONFIG).toBe(78));
  for (const bin of ["relayer", "statements", "mcp", "bot"]) {
    test(`${bin} with an empty env`, () => {
      const r = run(bin);
      expect(r.exitCode).toBe(78);
      expect(r.stderr.toString()).toMatch(/refus|env:/);
    });
  }
});

describe("the token listener (python) uses the same exits", () => {
  const TL = join(APP, "scripts", "token-ca", "token_ca.py");
  const listen = (extra: Record<string, string>) =>
    Bun.spawnSync(["python3", "-I", TL, "listen", "--once"], {
      env: { PATH: "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin", HOME: "/tmp", TL_SETTINGS: "/nonexistent/subrosa-token-ca.json", ...extra },
      timeout: 30_000,
    });
  test("missing settings exit 78", () => {
    const r = listen({});
    expect(r.exitCode).toBe(78);
    expect(r.stderr.toString()).toMatch(/refused/);
  });
});

describe("units restart a crash and keep a refusal stopped", () => {
  const dir = join(APP, "hosting");
  const LISTEN = join(APP, "scripts", "token-ca", "systemd", "subrosa-token-listen.service");
  const units = [...readdirSync(dir).filter((f) => f.endsWith(".service")).map((f) => join(dir, f)), LISTEN];
  test("units found", () => expect(units.length).toBeGreaterThanOrEqual(5));
  for (const u of units) {
    test(u.slice(APP.length + 1), () => {
      const s = readFileSync(u, "utf8");
      // A oneshot run started by a timer (the uptime check) is not a long-running service: the timer is its retry,
      // so it carries no Restart= line. It must still never be a long-running unit in disguise.
      if (/^Type=oneshot$/m.test(s)) {
        expect(existsSync(u.replace(/\.service$/, ".timer"))).toBe(true);
        expect(s).not.toMatch(/^Restart=/m);
        return;
      }
      expect(s).toMatch(/^Restart=(on-failure|always)$/m);
      expect(s).toMatch(/^RestartPreventExitStatus=78$/m);
      expect(s).not.toMatch(/^RestartPreventExitStatus=.*\b1\b/m);
    });
  }
});
