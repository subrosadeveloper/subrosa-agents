import { expect, test } from "bun:test";
import { setup, TAG } from "./helpers";
test("R5 status shows coarse buckets and no address or long digits (r2-enclave-05)", async () => {
  const s = setup(); s.enclave.issue("GOODcode01"); await s.say(`/link GOODcode01 ${TAG}`);
  const t = (await s.say("/status"))[0].text;
  expect(t).toContain("Open positions: 1-3");
  expect(t).toContain("Down from peak: 1-5%");
  expect(t).not.toContain("Today");
  expect(t).toContain("Agent key for hl-tradexyz: expires this week");
  expect(t).not.toMatch(/0x[0-9a-f]{6}/i);
  expect(t).not.toMatch(/\d+\.\d/);
  expect(t).not.toMatch(/\d{5,}/);
  expect(t).not.toContain("AAPL"); // no per-position detail
});
test("R5 a key-expiry or enclave outage never leaks anything", async () => {
  const s = setup(); s.enclave.issue("GOODcode01"); await s.say("/link GOODcode01"); s.enclave.down = true;
  expect((await s.say("/status"))[0].text).toContain("not available");
});
