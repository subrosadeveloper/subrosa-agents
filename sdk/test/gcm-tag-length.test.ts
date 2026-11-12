import { describe, it, expect } from "bun:test";
import { seal, open, newRecipientKey, type Statement } from "../src/receipts";
import { aeadSeal, aeadOpen } from "../../app/src/enclave/sealer";

const st = (epoch: number): Statement => ({ epoch, account: "0x" + "11".repeat(20), navUsd: 1000, pnlUsd: 5, positions: [], fills: [] } as unknown as Statement);

describe("AES-GCM accepts only a full 16-byte tag", () => {
  it("a statement whose tag is cut to 4 bytes is refused, the intact one opens", () => {
    const k = newRecipientKey();
    const s = seal(st(1), k.publicKey);
    expect(open(s, k.privateKey)).toEqual(st(1));
    const cut = { ...s, tag: Buffer.from(Buffer.from(s.tag, "base64").subarray(0, 4)).toString("base64") };
    expect(() => open(cut, k.privateKey)).toThrow();
  });
  it("the enclave sealer refuses a box whose tag was shortened", () => {
    const key = new Uint8Array(32).fill(7);
    const box = aeadSeal(key, new TextEncoder().encode("hello"), "aad");
    expect(new TextDecoder().decode(aeadOpen(key, box, "aad"))).toBe("hello");
    expect(() => aeadOpen(key, box.subarray(0, box.length - 12), "aad")).toThrow();
  });
});
