// R6: dataHash = keccak of the concatenated sealed bytes in bundle order (as sdk buildEpoch); the served bundle
// reproduces it.
import { describe, expect, test } from "bun:test";
import { concat, keccak256 } from "viem";
import { buildEpoch, sealedBytes } from "../../../sdk/src/receipts";
import { bundleDataHash, sealBundle } from "../../src/statements/build";
import { statementsApi } from "../../src/statements/http";
import { MemoryStore } from "../../src/statements/store";
import { makeHolder, stmt } from "./helpers";

const BOOK = `0x${"cc".repeat(32)}` as const;

describe("R6 dataHash", () => {
  const hs = Array.from({ length: 6 }, (_, i) => makeHolder(i));
  const b = sealBundle(BOOK, 1, "2026-11-02", hs.map((h) => ({ secret: h.holder.secret, recipientPublicKey: h.holder.statementPublicKey, statement: stmt(1) })));

  test("equals keccak(concat(sealedBytes)) in bundle order, the same rule as sdk buildEpoch", () => {
    expect(b.dataHash).toBe(keccak256(concat(b.items.map((x) => sealedBytes(x.sealed)))));
    const e = buildEpoch(BOOK, 1, hs.map((h) => ({ secret: h.holder.secret, recipientPublicKey: h.holder.statementPublicKey, statement: stmt(1) as never })), Math.random);
    expect(e.dataHash).toBe(bundleDataHash(e.items));
    // order matters: reversing the items changes it
    expect(bundleDataHash([...b.items].reverse())).not.toBe(b.dataHash);
  });

  test("the served bundle reproduces the dataHash and the root", async () => {
    const store = new MemoryStore();
    await store.put(b); await store.setTx(BOOK, 1, `0x${"01".repeat(32)}`);
    const app = statementsApi({ store, bookId: BOOK, accessLog: () => {} });
    const served = await (await app.request("/v1/epochs/1/bundle")).json();
    expect(bundleDataHash(served.items)).toBe(b.dataHash);
    expect(served.root).toBe(b.root);
    expect(served).toEqual(JSON.parse(JSON.stringify(b)));
  });

  test("empty bundle hashes the empty byte string", () => {
    expect(sealBundle(BOOK, 3, "2026-11-04", []).dataHash).toBe(keccak256("0x"));
  });
});
