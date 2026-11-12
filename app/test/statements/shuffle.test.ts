// R2: leaf order comes from crypto.randomInt, never from account order, creation time or a logged seed. Two runs
// over the same inputs give different orders and the same set.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { accountTag } from "../../../sdk/src/receipts";
import { sealBundle, shuffle } from "../../src/statements/build";
import { makeHolder, stmt } from "./helpers";

const BOOK = `0x${"aa".repeat(32)}` as const;
const hs = Array.from({ length: 24 }, (_, i) => makeHolder(i));
const inputs = () => hs.map((h) => ({ secret: h.holder.secret, recipientPublicKey: h.holder.statementPublicKey, statement: stmt(1) }));

describe("R2 shuffle", () => {
  test("two runs over the same inputs: different order, same set of tags", () => {
    const a = sealBundle(BOOK, 1, "2026-11-02", inputs()), b = sealBundle(BOOK, 1, "2026-11-02", inputs());
    const ta = a.items.map((x) => x.tag), tb = b.items.map((x) => x.tag);
    expect(ta).not.toEqual(tb);
    expect([...ta].sort()).toEqual([...tb].sort());
    // and neither run is the input (account) order
    const input = hs.map((h) => accountTag(h.holder.secret));
    expect(ta).not.toEqual(input);
    expect(tb).not.toEqual(input);
  });

  test("order is not the account order across many runs", () => {
    let same = 0;
    for (let i = 0; i < 20; i++) {
      const order = shuffle(hs.map((_, j) => j));
      if (order.every((v, j) => v === j)) same++;
    }
    expect(same).toBe(0);
  });

  test("uniform over permutations of 3 (6000 draws, each within 15% of 1000)", () => {
    const n = new Map<string, number>();
    for (let i = 0; i < 6000; i++) { const k = shuffle([0, 1, 2]).join(""); n.set(k, (n.get(k) ?? 0) + 1); }
    expect(n.size).toBe(6);
    for (const v of n.values()) expect(Math.abs(v - 1000)).toBeLessThan(150);
  });

  test("source: crypto.randomInt only; no Math.random, no seed, no time", () => {
    const src = readFileSync(join(import.meta.dir, "../../src/statements/build.ts"), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(src).toContain('import { randomInt } from "node:crypto"');
    expect(src).not.toMatch(/Math\.random|Date\.now|performance\.now|seed/i);
  });
});
