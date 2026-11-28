// The relayer's default self-submit guide is a file that ships in the repo (and so in the public copy), and it names
// the self-submit command and the forced-inclusion route.
import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_GUIDE } from "../../src/relayer/service.ts";

test("DEFAULT_GUIDE points at a shipped file that explains the self-submit exit", () => {
  const file = path.resolve(import.meta.dir, "../../..", DEFAULT_GUIDE);
  expect(fs.existsSync(file)).toBe(true);
  const text = fs.readFileSync(file, "utf8");
  expect(text).toContain("--self-submit");
  expect(text).toContain("--forced-inclusion");
  expect(text).not.toMatch(/anonymous|invisible|unhackable/i);
});
