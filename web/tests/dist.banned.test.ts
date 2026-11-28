import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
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
