import { describe, expect, test } from "bun:test";
import { createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import { concat, keccak256, toHex, type Hex } from "viem";
import { open, seal, type Statement } from "../src/receipts";
import { rootFromSignature } from "../src/derive";
import { statementKeyPair, statementScalar, STATEMENT_KEY_PKCS8_PREFIX } from "../src/statementkey";
import * as sdk from "../src/index";

const root = rootFromSignature(`0x${"ab".repeat(65)}` as Hex);
const st: Statement = { epoch: 1, account: "a", navUsd: 1, pnlUsd: 0, positions: [], fills: [] };

describe("statementKeyPair", () => {
  test("scalar = keccak('statement/v1' ‖ root ‖ uint32 index), wrapped in the fixed PKCS8 prefix", () => {
    const k = statementKeyPair(root, 3);
    const der = Buffer.from(k.privateKey, "base64").toString("hex");
    expect(der).toBe(STATEMENT_KEY_PKCS8_PREFIX + keccak256(concat([toHex("statement/v1"), root, toHex(3, { size: 4 })])).slice(2));
    expect(statementScalar(root, 3)).toBe(`0x${der.slice(STATEMENT_KEY_PKCS8_PREFIX.length)}` as Hex);
    // the prefix is exactly what node emits for an X25519 PKCS8 key
    const g = generateKeyPairSync("x25519").privateKey.export({ type: "pkcs8", format: "der" }).toString("hex");
    expect(g.slice(0, STATEMENT_KEY_PKCS8_PREFIX.length)).toBe(STATEMENT_KEY_PKCS8_PREFIX);
  });

  test("deterministic, index-separated, and the public half matches the private half", () => {
    const a = statementKeyPair(root, 0), b = statementKeyPair(root, 0), c = statementKeyPair(root, 1);
    expect(a).toEqual(b);
    expect(a.publicKey).not.toBe(c.publicKey);
    const pub = createPublicKey(createPrivateKey({ key: Buffer.from(a.privateKey, "base64"), format: "der", type: "pkcs8" }))
      .export({ type: "spki", format: "der" }).toString("base64");
    expect(pub).toBe(a.publicKey);
  });

  test("seals and opens with receipts.ts; another index cannot open", () => {
    const a = statementKeyPair(root, 0), c = statementKeyPair(root, 1);
    const s = seal(st, a.publicKey);
    expect(open(s, a.privateKey)).toEqual(st);
    expect(() => open(s, c.privateKey)).toThrow();
  });

  test("rejects a malformed root or index; exported from the package index", () => {
    expect(() => statementKeyPair("0x12" as Hex, 0)).toThrow(/32 bytes/);
    expect(() => statementKeyPair(root, -1)).toThrow(/uint32/);
    expect(sdk.statementKeyPair).toBe(statementKeyPair);
  });
});
