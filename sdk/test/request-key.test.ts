// The per-master request key is deterministic, per index, and domain-separated from every other derived value; the
// two messages of the seat contract (the owner's MAC, the newcomer's signature) are fixed strings.
import { describe, expect, test } from "bun:test";
import { concat, keccak256, toHex } from "viem";
import { deriveMaster, newcomerSignMessage, receiptSecret, requestKey, requestMacMessage, REQUEST_EPOCH_UNKNOWN } from "../src/derive";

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
  test("the MAC message is domain-separated and binds method, path, body hash, ts and epoch, in that order", () => {
    const h = ("0x" + "e3".repeat(32)) as `0x${string}`; // not-a-key: a body hash
    expect(requestMacMessage("GET", "/v1/masters/0xabc/status", h, 1_700_000_000_000, "ff.0000002a.1")).toBe(`subrosa-req-v2\nGET\n/v1/masters/0xabc/status\n${h}\n1700000000000\nff.0000002a.1`);
    const base = requestMacMessage("POST", "/p", h, 5, "a.00000001.0");
    for (const other of [requestMacMessage("GET", "/p", h, 5, "a.00000001.0"), requestMacMessage("POST", "/q", h, 5, "a.00000001.0"), requestMacMessage("POST", "/p", h, 6, "a.00000001.0"), requestMacMessage("POST", "/p", h, 5, "a.00000001.1")]) expect(other).not.toBe(base);
  });
  test("the unknown epoch has the enclave's epoch shape; the newcomer message carries no epoch and no domain tag", () => {
    expect(REQUEST_EPOCH_UNKNOWN).toMatch(/^[0-9a-f]{1,32}\.[0-9a-f]{8}\.[0-9a-f]{1,13}$/);
    const h = ("0x" + "e3".repeat(32)) as `0x${string}`; // not-a-key: a body hash
    expect(newcomerSignMessage("POST", "/v1/masters/0xabc/agents", h, 7)).toBe(`POST\n/v1/masters/0xabc/agents\n${h}\n7`);
  });
});
