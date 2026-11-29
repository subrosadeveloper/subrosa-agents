// Row 54 (Backend B:162): `hip3Open()` covers the trade.xyz / HIP-3 oracle calendar, 24/7 with an internal weekend session.
import { describe, expect, test } from "bun:test";
import { hip3Open, hip3Session, regime } from "../src/calendar";

const et = (iso: string) => Date.parse(iso); // ISO with offset
describe("hip3Open", () => {
  test("open at every hour of a full week, a NYSE holiday and an early close included", () => {
    const start = et("2026-11-23T00:00:00-05:00"); // Mon; Thu 26 Nov is Thanksgiving, Fri 27 an early close
    for (let h = 0; h < 24 * 7; h++) expect(hip3Open(start + h * 3_600_000)).toBe(true);
    expect(regime(et("2026-11-26T12:00:00-05:00"))).toBe("holiday");
    expect(hip3Open(et("2026-11-26T12:00:00-05:00"))).toBe(true);
  });
  test("the internal weekend session runs Fri 20:00 to Sun 20:00 ET, across DST", () => {
    expect(hip3Session(et("2026-11-27T19:59:00-05:00"))).toBe("oracle");
    expect(hip3Session(et("2026-11-27T20:00:00-05:00"))).toBe("internal-weekend");
    expect(hip3Session(et("2026-11-29T19:59:00-05:00"))).toBe("internal-weekend");
    expect(hip3Session(et("2026-11-29T20:00:00-05:00"))).toBe("oracle");
    expect(hip3Session(et("2026-07-10T20:00:00-04:00"))).toBe("internal-weekend"); // summer time
    expect(hip3Open(et("2026-11-28T12:00:00-05:00"))).toBe(true);
  });
  test("a bad timestamp is not open", () => { expect(hip3Open(Number.NaN)).toBe(false); });
});
