// Todo 25: the per-master request key is deterministic, per index, and domain-separated from every other derived value.
import { describe, expect, test } from "bun:test";
import { concat, keccak256, toHex } from "viem";
import { deriveMaster, receiptSecret, requestKey } from "../src/derive";

const ROOT = ("0x" + "a7".repeat(32)) as `0x${string}`; // not-a-key: a fixed test root

describe("requestKey", () => {
  test("is keccak256(\"request-mac/v1\" || root || index) and deterministic", () => {
    expect(requestKey(ROOT, 3)).toBe(keccak256(concat([toHex("request-mac/v1"), ROOT, toHex(3, { size: 4 })])));
    expect(requestKey(ROOT, 3)).toBe(requestKey(ROOT, 3));
  });
  test("differs per index and per root, and from the master key and the receipt secret", () => {
    const all = new Set<string>();
    for (let i = 0; i < 10; i++) {
      all.add(requestKey(ROOT, i)); all.add(receiptSecret(ROOT, i)); all.add(deriveMaster(ROOT, i).privateKey);
    }
    expect(all.size).toBe(30);
    expect(requestKey(("0x" + "a8".repeat(32)) as `0x${string}`, 0)).not.toBe(requestKey(ROOT, 0));
  });
});
