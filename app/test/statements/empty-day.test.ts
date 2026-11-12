// R5: with no accounts, one padding leaf keccak("subrosa-empty", epoch) is posted with leaves = 0, so the sequence
// never stalls.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { concat, keccak256, toHex } from "viem";
import { emptyLeaf, sealBundle } from "../../src/statements/build";
import { chainSetup, D, makeJob } from "./helpers";

let s: Awaited<ReturnType<typeof chainSetup>>;
beforeAll(async () => { s = await chainSetup(); }, 60_000);
afterAll(async () => { await s?.a.stop(); });

describe("R5 empty day", () => {
  test("the padding leaf is keccak('subrosa-empty' ‖ uint64 epoch), distinct per epoch", () => {
    expect(emptyLeaf(4)).toBe(keccak256(concat([toHex("subrosa-empty"), toHex(4n, { size: 8 })])));
    expect(emptyLeaf(4)).not.toBe(emptyLeaf(5));
    expect(sealBundle(s.bookId, 4, "2026-11-05", [])).toMatchObject({ root: emptyLeaf(4), count: 0, items: [] });
  });

  test("days with no accounts post the padding root with leaves = 0, and the next day with accounts follows", async () => {
    let holders: { secret: `0x${string}`; statementPublicKey: string; masterId: string; label: string; venues: string[] }[] = [];
    const { job } = makeJob({ bookId: s.bookId, board: s.board, reporter: s.reporter, holders: async () => holders });
    expect(await job.runJob(D("2026-11-04") + 900_000)).toEqual({ posted: [1, 2], skipped: "" });
    for (const e of [1, 2]) expect(await s.board.root(s.bookId, e)).toMatchObject({ root: emptyLeaf(e), leaves: 0 });
    holders = [(await import("./helpers")).makeHolder(0).holder];
    expect(await job.runJob(D("2026-11-05") + 900_000)).toEqual({ posted: [3], skipped: "" });
    expect((await s.board.root(s.bookId, 3)).leaves).toBe(1);
  });
});
