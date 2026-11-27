import { describe, expect, test } from "bun:test";
import { LIST_VERSION, RESTRICTED, surfaceAllowed } from "../src/geofence";

describe("geofence list", () => {
  test("closed codes", () => {
    for (const c of "US CA GB CH AE SG CU IR KP SY RU BY UA".split(" ")) {
      expect(RESTRICTED.has(c)).toBe(true);
      expect(surfaceAllowed(c)).toBe(false);
      expect(surfaceAllowed(c.toLowerCase())).toBe(false);
    }
    expect(RESTRICTED.size).toBe(13);
  });
  test("the Lighter-only entries left with Lighter", () => {
    for (const c of "CN VE SD MM".split(" ")) expect(surfaceAllowed(c)).toBe(true);
  });
  test("20 open codes", () => {
    for (const c of "DE FR NL SE NO JP KR AU NZ BR MX AR IN ZA IE ES IT PT PL AT".split(" ")) {
      expect(surfaceAllowed(c)).toBe(true);
    }
  });
  test("unknown is closed", () => {
    for (const v of [undefined, "", "XX", "xx", "T1", "t1", "USA", "1", "zz9", "  "]) expect(surfaceAllowed(v as any)).toBe(false);
  });
  test("version", () => expect(LIST_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/));
});
