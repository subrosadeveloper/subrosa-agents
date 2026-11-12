// R1: leaves and proofs built by the job verify on the real ReceiptBoard (verify() on anvil) for trees of 1, 2, 3, 7
// and 1,000 leaves; the sdk leaf equals the contract's leafOf.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { parseAbi } from "viem";
import { leaf } from "../../../sdk/src/receipts";
import { sealBundle } from "../../src/statements/build";
import { postEpoch } from "../../src/statements/chain";
import { chainSetup, makeHolder, stmt } from "./helpers";

let s: Awaited<ReturnType<typeof chainSetup>>;
beforeAll(async () => { s = await chainSetup(); }, 60_000);
afterAll(async () => { await s?.a.stop(); });

describe("R1 byte compatibility with ReceiptBoard", () => {
  let epoch = 0;
  for (const n of [1, 2, 3, 7, 1000]) {
    test(`${n} leaves: every proof verifies on chain`, async () => {
      epoch++;
      const hs = Array.from({ length: n }, (_, i) => makeHolder(i));
      const b = sealBundle(s.bookId, epoch, "2026-11-02", hs.map((h) => ({ secret: h.holder.secret, recipientPublicKey: h.holder.statementPublicKey, statement: stmt(epoch) })));
      await postEpoch(b, s.reporter, s.board);
      const r = await s.board.root(s.bookId, epoch);
      expect(r.root).toBe(b.root);
      expect(r.leaves).toBe(n);
      const oks = await Promise.all(b.items.map((it) => s.board.verify(s.bookId, epoch, it.tag, it.payloadHash, it.proof)));
      expect(oks.every(Boolean)).toBe(true);
      expect(oks.length).toBe(n);
      const it = b.items[0];
      const onChainLeaf = await s.a.client.readContract({ address: s.boardAddr, abi: parseAbi(["function leafOf(bytes32,uint64,bytes32,bytes32) pure returns (bytes32)"]),
        functionName: "leafOf", args: [s.bookId, BigInt(epoch), it.tag, it.payloadHash] });
      expect(onChainLeaf).toBe(leaf(s.bookId, epoch, it.tag, it.payloadHash));
      // a wrong payload hash or a proof from another epoch does not verify
      expect(await s.board.verify(s.bookId, epoch, it.tag, `0x${"ab".repeat(32)}`, it.proof)).toBe(false);
      if (epoch > 1) expect(await s.board.verify(s.bookId, epoch - 1, it.tag, it.payloadHash, it.proof)).toBe(false);
    }, 120_000);
  }
});
