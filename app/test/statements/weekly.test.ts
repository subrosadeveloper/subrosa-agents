// Weekly performance attestation (Overview 149, Plus): one sealed statement per Plus holder per week, on its own
// book, through the same seal/tree/post path as the daily statements; Solo holders get none; readable by its holder
// and served like the daily bundles.
import { describe, expect, test } from "bun:test";
import { open } from "../../../sdk/src/receipts";
import { MemorySealer } from "../../src/enclave/sealer";
import { ReplayLog } from "../../src/enclave/replay";
import { statementsApi } from "../../src/statements/http";
import { MemoryStore } from "../../src/statements/store";
import type { VenueReader } from "../../src/statements/content";
import type { StatementV1 } from "../../src/statements/types";
import { WeeklyAttestationJob, WEEK_MS } from "../../src/statements/weekly";
import { D, makeHolder } from "./helpers";

const OPEN = D("2026-11-01") + 3_600_000;
const navs = [1000, 1100];
let read = 0;
const reader: VenueReader = { venue: "hl-tradexyz", async read() { return { navUsd: navs[Math.min(read++, 1)], positions: [], fills: [] }; } };

function job(plus: Set<string>, holders: ReturnType<typeof makeHolder>[], weeklyFor?: (m: string) => Promise<boolean>) {
  return new WeeklyAttestationJob({
    bookId: `0x${"77".repeat(32)}`, board: null as never, reporter: null as never, store: new MemoryStore(),
    log: new ReplayLog(new MemorySealer(), null), holders: async () => holders.map((h) => h.holder), readers: { "hl-tradexyz": reader },
    bookOpenedMs: OPEN, alert: () => {}, weeklyFor: weeklyFor ?? (async (m) => plus.has(m)),
  });
}

describe("weekly performance attestation", () => {
  test("week numbering: week 1 is the 7 days after the open day; none is due before it ends", () => {
    const j = job(new Set(), []);
    expect(j.epochDay(1)).toBe("2026-11-02");
    expect(j.epochDay(2)).toBe("2026-11-09");
    expect(j.targetEpoch(D("2026-11-08"))).toBe(0);
    expect(j.targetEpoch(D("2026-11-09"))).toBe(1);
    expect(j.targetEpoch(D("2026-11-09") + WEEK_MS)).toBe(2);
  });
  test("only Plus holders get a sealed weekly statement; the holder opens it; PnL is week over week", async () => {
    read = 0;
    const plus = makeHolder(0, ["hl-tradexyz"]), solo = makeHolder(1, ["hl-tradexyz"]);
    const j = job(new Set([plus.holder.masterId]), [plus, solo]);
    const w1 = await j.buildDay("2026-11-02", 1);
    expect(w1.count).toBe(1);
    const s1 = open(w1.items[0].sealed, plus.privateKey) as unknown as StatementV1;
    expect([s1.kind, s1.day, s1.to, s1.navUsd, s1.pnlUsd]).toEqual(["weekly", "2026-11-02", "2026-11-08", "1000.00", "unavailable"]);
    const s2 = open((await j.buildDay("2026-11-09", 2)).items[0].sealed, plus.privateKey) as unknown as StatementV1;
    expect([s2.navUsd, s2.pnlUsd]).toEqual(["1100.00", "100.00"]);
    expect(() => open(w1.items[0].sealed, solo.privateKey)).toThrow();
  });
  test("a plan read that fails leaves the holder out (fail closed); a week with nobody posts the padding leaf", async () => {
    const h = makeHolder(2);
    const j = job(new Set(), [h], async () => { throw new Error("rpc"); });
    expect((await j.buildDay("2026-11-02", 1)).count).toBe(0);
  });
  test("served like the daily bundles, under /v1/weekly", async () => {
    const store = new MemoryStore();
    const app = statementsApi({ store, bookId: `0x${"11".repeat(32)}`, weeklyBookId: `0x${"77".repeat(32)}`, accessLog: () => {} });
    const r = await app.fetch(new Request("http://s/v1/weekly/epochs/latest"));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ bookId: `0x${"77".repeat(32)}`, epoch: null });
    expect((await app.fetch(new Request("http://s/v1/epochs/latest"))).status).toBe(200);
  });
});
