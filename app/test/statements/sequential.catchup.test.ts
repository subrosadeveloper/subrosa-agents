// R4: the job posts lastEpoch + 1 and catches up missed days in order, one tx each; it never posts a past epoch twice
// and never skips. Also: a broken replay log stops the job before anything is posted, and low gas alerts.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { parseEther } from "viem";
import { postEpoch } from "../../src/statements/chain";
import { MemoryStore } from "../../src/statements/store";
import { sealBundle } from "../../src/statements/build";
import { chainSetup, D, fund, makeJob } from "./helpers";

let s: Awaited<ReturnType<typeof chainSetup>>;
beforeAll(async () => { s = await chainSetup(3); }, 60_000);
afterAll(async () => { await s?.a.stop(); });
const at = (day: string, min = 15) => D(day) + min * 60_000;

describe("R4 sequential catch-up", () => {
  const store = new MemoryStore();
  const mk = () => makeJob({ bookId: s.bookId, board: s.board, reporter: s.reporter, store, holders: async () => s.holders.map((h) => h.holder) });

  test("epoch N = day N after the open day; nothing is due before day 1 ends", async () => {
    const { job } = mk();
    expect(job.epochDay(1)).toBe("2026-11-02");
    expect(job.targetEpoch(D("2026-11-02") + 23 * 3_600_000)).toBe(0);
    expect(job.targetEpoch(at("2026-11-03"))).toBe(1);
    expect(await job.runJob(D("2026-11-02") + 3_600_000)).toEqual({ posted: [], skipped: "up to date" });
  });

  test("three missed days post 1, 2, 3 in order, one tx each; a rerun posts nothing", async () => {
    const { job } = mk();
    const n0 = await s.a.client.getTransactionCount({ address: s.reporter.address });
    expect(await job.runJob(at("2026-11-05"))).toEqual({ posted: [1, 2, 3], skipped: "" });
    expect(await s.a.client.getTransactionCount({ address: s.reporter.address })).toBe(n0 + 3);
    expect((await s.board.book(s.bookId)).lastEpoch).toBe(3);
    for (const e of [1, 2, 3]) {
      const st = (await store.get(s.bookId, e))!;
      expect(st.bundle.day).toBe(job.epochDay(e));
      expect((await s.board.root(s.bookId, e)).root).toBe(st.bundle.root);
    }
    expect(await job.runJob(at("2026-11-05", 600))).toEqual({ posted: [], skipped: "up to date" });
    expect(await s.a.client.getTransactionCount({ address: s.reporter.address })).toBe(n0 + 3);
    expect(await job.runJob(at("2026-11-06"))).toEqual({ posted: [4], skipped: "" });
  });

  test("a past epoch can never be posted again; a gap is refused by the board", async () => {
    const old = (await store.get(s.bookId, 2))!.bundle;
    await expect(postEpoch(old, s.reporter, s.board)).rejects.toThrow();
    await expect(postEpoch(sealBundle(s.bookId, 9, "2026-11-10", []), s.reporter, s.board)).rejects.toThrow();
    expect((await s.board.book(s.bookId)).lastEpoch).toBe(4);
  });

  test("a bundle stored before a crash is posted as stored, not rebuilt", async () => {
    const { job } = mk();
    const pre = await store.put(await job.buildDay(job.epochDay(5), 5)); // built, then the process died before post
    expect(await job.runJob(at("2026-11-07"))).toEqual({ posted: [5], skipped: "" });
    expect((await s.board.root(s.bookId, 5)).root).toBe(pre.bundle.root);
    expect((await store.get(s.bookId, 5))!.json).toBe(pre.json);
  });

  test("a broken replay log for the day stops the job and posts nothing", async () => {
    const { job, alerts, log } = mk();
    const day = job.epochDay(6), ms = D(day) + 60_000;
    await log.append({ nowMs: ms, masterId: "0xm", kind: "event", inputs: null, decision: null, children: [], venueResults: [] });
    await log.append({ nowMs: ms + 1, masterId: "0xm", kind: "event", inputs: null, decision: null, children: [], venueResults: [] });
    const lines = await log.lines(day);
    await log.writeLines(day, [lines[1]]); // an insider deletes the first entry
    expect(await job.runJob(at("2026-11-09"))).toEqual({ posted: [], skipped: `replay log broken for ${day}` });
    expect(alerts.some((a) => /replay log broken/.test(a))).toBe(true);
    expect((await s.board.book(s.bookId)).lastEpoch).toBe(5);
    expect(await store.get(s.bookId, 6)).toBeNull();
  });

  test("low reporter gas alerts; the epoch still posts in order", async () => {
    const { job, alerts } = mk();
    const bal = await s.a.client.getBalance({ address: s.reporter.address });
    await fund(s.a, s.reporter.address, "0.0004");
    expect(bal > parseEther("0.0004")).toBe(true);
    expect(await job.runJob(at("2026-11-08"))).toEqual({ posted: [6], skipped: "" });
    expect(alerts.some((a) => /reporter gas low/.test(a))).toBe(true);
  });
});
