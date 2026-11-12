// R3: each statement is sealed with the holder's statementKeyPair(root, index).publicKey as registered from the web
// app; another holder's key cannot open it.
import { describe, expect, test } from "bun:test";
import { open } from "../../../sdk/src/receipts";
import { accountTag } from "../../../sdk/src/receipts";
import { MemorySealer } from "../../src/enclave/sealer";
import { sealBundle } from "../../src/statements/build";
import { HolderRegistry } from "../../src/statements/holders";
import { makeHolder, stmt } from "./helpers";

const BOOK = `0x${"bb".repeat(32)}` as const;

describe("R3 sealed to the holder only", () => {
  test("each holder opens exactly its own statement and no other", async () => {
    const hs = Array.from({ length: 5 }, (_, i) => makeHolder(i));
    const reg = new HolderRegistry(new MemorySealer());
    for (const h of hs) await reg.register(h.holder);
    const list = await reg.list();
    const b = sealBundle(BOOK, 1, "2026-11-02", list.map((h) => ({ secret: h.secret, recipientPublicKey: h.statementPublicKey, statement: stmt(1, h.label) })));
    for (const h of hs) {
      const mine = b.items.find((x) => x.tag === accountTag(h.holder.secret))!;
      expect((open(mine.sealed, h.privateKey) as unknown as { account: string }).account).toBe(h.holder.label);
      for (const other of b.items.filter((x) => x !== mine)) expect(() => open(other.sealed, h.privateKey)).toThrow();
    }
  });

  test("the bundle carries no label, master id or public key in clear", () => {
    const hs = Array.from({ length: 3 }, (_, i) => makeHolder(i));
    const b = sealBundle(BOOK, 1, "2026-11-02", hs.map((h) => ({ secret: h.holder.secret, recipientPublicKey: h.holder.statementPublicKey, statement: stmt(1, h.holder.label) })));
    const json = JSON.stringify(b);
    for (const h of hs) for (const s of [h.holder.label, h.holder.masterId, h.holder.statementPublicKey, h.holder.secret.slice(2)]) expect(json).not.toContain(s);
  });

  test("registration refuses a key that is not an X25519 public key", async () => {
    const reg = new HolderRegistry(new MemorySealer());
    const h = makeHolder(0).holder;
    await expect(reg.register({ ...h, statementPublicKey: makeHolder(1).privateKey })).rejects.toThrow(/X25519/);
    await expect(reg.register({ ...h, secret: "0x12" })).rejects.toThrow(/32 bytes/);
    await reg.register(h); await reg.register({ ...h, label: "renamed" });
    expect((await reg.list()).map((x) => x.label)).toEqual(["renamed"]);
  });
});
