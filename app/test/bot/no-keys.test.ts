import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
const dir = new URL("../../src/bot/", import.meta.url).pathname;
test("R1 the bot module imports no key code, signing code or derive code", () => {
  const bad = /enclave\/|\/enclave|viem|sdk|derive|accounts|keystore|sealer|relayer/i;
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));
  expect(files.length).toBeGreaterThan(5);
  for (const f of files) {
    const src = readFileSync(dir + f, "utf8");
    for (const m of src.matchAll(/(?:from|import\()\s*["']([^"']+)["']/g)) { const ok = /^\.\/[a-zA-Z]+$/.test(m[1]) || ["node:fs", "zod", "postgres"].includes(m[1]); expect([f, m[1], ok && !(bad.test(m[1]) && !m[1].startsWith("./"))]).toEqual([f, m[1], true]); }
    expect(/privateKey|mnemonic|signMessage|signTypedData|deriveRoot/.test(src)).toBe(false);
  }
});
