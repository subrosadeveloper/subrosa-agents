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
