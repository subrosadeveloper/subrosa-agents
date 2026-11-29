// A refused configuration exits EXIT_CONFIG (78) so systemd keeps the unit stopped; a crash exits 1 and is restarted.
// Before this, refusals exited 1, the same as a crash, so a crashed relayer stayed down and every exit had to be
// self-submitted (delta review 2026-11-29, DR3-3).
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { EXIT_CONFIG } from "../../src/config";

const APP = join(import.meta.dir, "..", "..");
const BUN = process.execPath;
const run = (bin: string, extra: Record<string, string> = {}) =>
  Bun.spawnSync([BUN, `src/bin/${bin}.ts`], { cwd: APP, env: { PATH: "/usr/bin:/bin", HOME: "/tmp", ...extra }, timeout: 30_000 });

describe("refused configuration exits 78", () => {
  test("EXIT_CONFIG is 78", () => expect(EXIT_CONFIG).toBe(78));
  for (const bin of ["relayer", "statements", "mcp", "enclave", "bot"]) {
    test(`${bin} with an empty env`, () => {
      const r = run(bin);
      expect(r.exitCode).toBe(78);
      expect(r.stderr.toString()).toMatch(/refus|env:/);
    });
  }
});

describe("units restart a crash and keep a refusal stopped", () => {
  const dir = join(APP, "hosting");
  const units = readdirSync(dir).filter((f) => f.endsWith(".service"));
  test("units found", () => expect(units.length).toBeGreaterThanOrEqual(4));
  for (const u of units) {
    test(u, () => {
      const s = readFileSync(join(dir, u), "utf8");
      expect(s).toMatch(/^Restart=(on-failure|always)$/m);
      expect(s).toMatch(/^RestartPreventExitStatus=78$/m);
      expect(s).not.toMatch(/^RestartPreventExitStatus=.*\b1\b/m);
    });
  }
});
