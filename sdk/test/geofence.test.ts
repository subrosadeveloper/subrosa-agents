import { describe, expect, test } from "bun:test";
import { LIST_VERSION, RESTRICTED, surfaceAllowed } from "../src/geofence";

describe("geofence list", () => {
  test("closed codes", () => {
    for (const c of "US CA GB CH AE SG CU IR KP SY RU BY UA CN VE SD MM".split(" ")) {
      expect(RESTRICTED.has(c)).toBe(true);
      expect(surfaceAllowed(c)).toBe(false);
      expect(surfaceAllowed(c.toLowerCase())).toBe(false);
    }
    expect(RESTRICTED.size).toBe(17);
  });
  test("the list never shrinks: every code closed before the port stays closed", () => {
    // pre-port list (LIST_VERSION 2026-11-11); removing any code needs the owner's decision
    for (const c of "US CA GB CH AE SG CU IR KP SY RU BY CN UA VE SD MM".split(" ")) expect(surfaceAllowed(c)).toBe(false);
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
