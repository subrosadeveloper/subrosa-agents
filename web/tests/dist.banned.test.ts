import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { BANNED } from "../src/copy";

// Greps the built app (html, css and the app chunks). Third-party code lives in the vendor chunk, which is not our copy.
const dist = path.resolve(__dirname, "../dist");
describe("R1 dist: the build carries no banned wording", () => {
  it.skipIf(!fs.existsSync(dist))("dist files", () => {
    const files = fs.readdirSync(dist, { recursive: true, encoding: "utf8" }).map((f) => path.join(dist, f))
      .filter((f) => fs.statSync(f).isFile() && !/vendor-/.test(path.basename(f)));
    expect(files.length).toBeGreaterThan(1);
    for (const f of files) {
      const text = fs.readFileSync(f, "utf8");
      for (const re of BANNED) expect(re.test(text), `${re} in ${path.basename(f)}`).toBe(false);
    }
  });
  it("dist exists (run bun run build first)", () => { expect(fs.existsSync(dist)).toBe(true); });
});

// The whole env object must never reach the bundle: on Vercel it carried VERCEL_GIT_* values (the private repo's owner
// and name, the commit author) into the public app (2026-11-28). Every file is checked, vendor chunks included.
describe("dist: no build-system or private-repo values", () => {
  it.skipIf(!fs.existsSync(dist))("no VERCEL_* keys and no whole-env object in any built file", () => {
    const files = fs.readdirSync(dist, { recursive: true, encoding: "utf8" }).map((f) => path.join(dist, f))
      .filter((f) => fs.statSync(f).isFile() && /\.(js|html|css|map)$/.test(f));
    for (const f of files) {
      const text = fs.readFileSync(f, "utf8");
      expect(/VERCEL_[A-Z_]+/.test(text), `VERCEL_* in ${path.basename(f)}`).toBe(false);
      expect(/VERCEL_GIT|REPO_OWNER|REPO_SLUG|COMMIT_AUTHOR/.test(text), `build metadata in ${path.basename(f)}`).toBe(false);
    }
  });
});

// DR2-L3: the checks above only see VERCEL_* text when the build ran on Vercel, so locally and in CI a dynamic env read
// slipped through. This test builds once itself, with Vercel-style VITE_VERCEL_* values set to sentinels, and fails if
// any sentinel, any VERCEL_ name or the inlined whole-env object reaches any built file. It also refuses a dynamic read
// in the source (import.meta.env[...] or import.meta.env cast as a record).
const SENTINELS: Record<string, string> = {
  VITE_VERCEL_GIT_REPO_OWNER: "zqsentinelowner7f3a",
  VITE_VERCEL_GIT_REPO_SLUG: "zqsentinelslug9c1d",
  VITE_VERCEL_GIT_COMMIT_AUTHOR_LOGIN: "zqsentinelauthor44e2",
  VITE_VERCEL_ENV: "zqsentinelenv0b7c",
  VITE_VERCEL_URL: "zqsentinelurl5d90.example",
};
describe("DR2-L3: a build with Vercel-style values set carries none of them", () => {
  it("source: every import.meta.env read is by full static name", () => {
    const src = path.resolve(__dirname, "../src");
    const files = fs.readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => /\.(ts|tsx)$/.test(f));
    for (const f of files) {
      // comments may name the pattern; only code counts
      const text = fs.readFileSync(path.join(src, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
      expect(/import\.meta\.env\s*\[/.test(text), `dynamic import.meta.env[...] in ${f}`).toBe(false);
      expect(/import\.meta\.env\s+as\b|\(\s*import\.meta\.env\s*\)|=\s*import\.meta\.env\s*[;,)]/.test(text), `whole import.meta.env object used in ${f}`).toBe(false);
    }
  });
  it("fixture build: no sentinel, no VERCEL_ name, no whole-env object", () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "sbr-dist-env-"));
    try {
      const vite = path.resolve(__dirname, "../node_modules/.bin/vite");
      const r = spawnSync(vite, ["build", "--outDir", out, "--emptyOutDir", "--logLevel", "error"], {
        cwd: path.resolve(__dirname, ".."), env: { ...process.env, ...SENTINELS, NODE_ENV: "production" }, encoding: "utf8",
      });
      expect(r.status, `vite build failed: ${r.stderr?.slice(0, 400)}`).toBe(0);
      const files = fs.readdirSync(out, { recursive: true, encoding: "utf8" }).map((f) => path.join(out, f))
        .filter((f) => fs.statSync(f).isFile() && /\.(js|html|css|map)$/.test(f));
      expect(files.length).toBeGreaterThan(1);
      for (const f of files) {
        const text = fs.readFileSync(f, "utf8");
        for (const v of Object.values(SENTINELS)) expect(text.includes(v), `sentinel ${v} in ${path.basename(f)}`).toBe(false);
        expect(/VERCEL_[A-Z_]+/.test(text), `VERCEL_* in ${path.basename(f)}`).toBe(false);
        expect(/BASE_URL:"\/"/.test(text), `whole env object inlined in ${path.basename(f)}`).toBe(false);
      }
    } finally { fs.rmSync(out, { recursive: true, force: true }); }
  }, 180_000);
});
