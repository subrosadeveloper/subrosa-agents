// R9: NAV, PnL, positions and fills per venue for the day from the replay log and venue reads, amounts in USD with
// cents; a venue read failure is written as "unavailable" rather than a guess.
import { describe, expect, test } from "bun:test";
import { open } from "../../../sdk/src/receipts";
import { MemorySealer } from "../../src/enclave/sealer";
import { ReplayLog } from "../../src/enclave/replay";
import { buildStatement, memoryNav, type VenueReader } from "../../src/statements/content";
import { Board } from "../../src/statements/chain";
import { usd, type StatementV1 } from "../../src/statements/types";
import { D, makeHolder, makeJob, memReporter } from "./helpers";

const DAY = "2026-11-02", START = D(DAY), END = START + 86_400_000;
const okReader = (nav: number): VenueReader => ({ venue: "hl-tradexyz", read: async () => ({ navUsd: nav,
  positions: [{ market: "xyz:NVDA", notionalUsd: 250.456 }],
  fills: [{ market: "xyz:NVDA", side: "buy", usd: 100.004, px: 181.25, atMs: START + 5000, clientId: "0xc1" },
    { market: "xyz:NVDA", side: "sell", usd: 7, px: 180, atMs: START - 1 }] }) });
const badReader: VenueReader = { venue: "hl-kinetiq", read: async () => { throw new Error("502 from venue"); } };

async function logWithSends(masterId: string) {
  const log = new ReplayLog(new MemorySealer(), null);
  await log.append({ nowMs: START + 1000, masterId, kind: "send", inputs: null, decision: null, children: [],
    venueResults: [{ clientId: "0xa1", ok: true, attempts: 1, usd: 50.1, reduceOnly: false, venue: "hl-kinetiq", market: "NVDA-PERP", side: "long", atMs: START + 1000 }] });
  await log.append({ nowMs: START + 2000, masterId, kind: "send", inputs: null, decision: null, children: [],
    venueResults: [{ clientId: "0xa2", ok: false, code: "rejected", attempts: 3, usd: 9, reduceOnly: false, venue: "hl-kinetiq", market: "NVDA-PERP", side: "long", atMs: START + 2000 }] });
  await log.append({ nowMs: START + 3000, masterId: "0xsomeoneelse", kind: "send", inputs: null, decision: null, children: [],
    venueResults: [{ clientId: "0xb1", ok: true, attempts: 1, usd: 999, reduceOnly: false, venue: "hl-kinetiq", market: "TSLA-PERP", side: "short", atMs: START + 3000 }] });
  return log;
}

describe("R9 statement content", () => {
  test("usd(): cents, rounded, no negative zero", () => {
    expect(usd(1)).toBe("1.00"); expect(usd(2.005)).toMatch(/^2\.0[01]$/); expect(usd(-3.071)).toBe("-3.07"); expect(usd(-0.001)).toBe("0.00");
    expect(() => usd(NaN)).toThrow();
  });

  test("venue reads give NAV, positions and the day's fills in USD with cents; PnL from the previous NAV", async () => {
    const h = makeHolder(0, ["hl-tradexyz"]).holder, nav = memoryNav();
    const first = await buildStatement({ epoch: 1, day: DAY, dayStartMs: START, dayEndMs: END, holder: h, entries: [], readers: { "hl-tradexyz": okReader(1000.5) }, nav });
    const v = first.venues[0];
    expect(v).toMatchObject({ venue: "hl-tradexyz", navUsd: "1000.50", pnlUsd: "unavailable", positions: [{ market: "xyz:NVDA", notionalUsd: "250.46" }] });
    expect(v.fills).toEqual([{ market: "xyz:NVDA", side: "buy", usd: "100.00", px: "181.25", atMs: START + 5000, clientId: "0xc1" }]); // previous-day fill dropped
    expect(first.navUsd).toBe("1000.50"); expect(first.pnlUsd).toBe("unavailable");
    const second = await buildStatement({ epoch: 2, day: "2026-11-03", dayStartMs: END, dayEndMs: END + 86_400_000, holder: h, entries: [], readers: { "hl-tradexyz": okReader(990.25) }, nav });
    expect(second.venues[0].pnlUsd).toBe("-10.25"); expect(second.pnlUsd).toBe("-10.25");
    for (const s of [first, second]) for (const x of [s.navUsd, s.pnlUsd, ...s.venues.flatMap((q) => [q.navUsd, q.pnlUsd, ...q.fills.map((f) => f.usd)])]) expect(x).toMatch(/^(-?\d+\.\d{2}|unavailable)$/);
  });

  test("a failed venue read is 'unavailable'; the logged fills of that venue stay, px unavailable; other masters excluded", async () => {
    const h = makeHolder(0, ["hl-tradexyz"]).holder;
    const log = await logWithSends(h.masterId);
    const s = await buildStatement({ epoch: 1, day: DAY, dayStartMs: START, dayEndMs: END, holder: h, entries: await log.verified(DAY),
      readers: { "hl-tradexyz": okReader(10), arcus: badReader }, nav: memoryNav() });
    const arcus = s.venues.find((v) => v.venue === "hl-kinetiq")!;
    expect(arcus).toEqual({ venue: "hl-kinetiq", navUsd: "unavailable", pnlUsd: "unavailable", positions: "unavailable",
      fills: [{ market: "NVDA-PERP", side: "buy", usd: "50.10", px: "unavailable", atMs: START + 1000, clientId: "0xa1" }] });
    expect(s.navUsd).toBe("unavailable"); // never a partial total
    expect(JSON.stringify(s)).not.toContain("TSLA-PERP");
  });

  test("a venue with no reader configured is 'unavailable', not zero", async () => {
    const h = makeHolder(0, ["hl-kinetiq"]).holder;
    const s = await buildStatement({ epoch: 1, day: DAY, dayStartMs: START, dayEndMs: END, holder: h, entries: [], readers: {}, nav: memoryNav() });
    expect(s.venues).toEqual([{ venue: "hl-kinetiq", navUsd: "unavailable", pnlUsd: "unavailable", positions: "unavailable", fills: [] }]);
  });

  test("through the job: buildDay seals content from the replay log that the holder decrypts", async () => {
    const hh = makeHolder(0, []);
    const log = await logWithSends(hh.holder.masterId);
    const board = new Board(`0x${"00".repeat(20)}`, "http://127.0.0.1:1");
    const { job } = makeJob({ bookId: `0x${"ee".repeat(32)}`, board, reporter: await memReporter(), log, holders: async () => [hh.holder], bookOpenedMs: D("2026-11-01") });
    const b = await job.buildDay(DAY, 1);
    const st = open(b.items[0].sealed, hh.privateKey) as unknown as StatementV1;
    expect(st).toMatchObject({ v: 1, epoch: 1, day: DAY, account: "account 0" });
    expect(st.venues[0].fills[0]).toMatchObject({ usd: "50.10", px: "unavailable" });
    await expect(job.buildDay("2026-11-05", 1)).rejects.toThrow(/epoch 1 is day 2026-11-02/);
  });
});
