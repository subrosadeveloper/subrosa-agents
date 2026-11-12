import { expect, test } from "bun:test";
import { setup, TAG } from "./helpers";
test("R3 a code works once", async () => {
  const s = setup(); s.enclave.issue("GOODcode01");
  expect((await s.say(`/link GOODcode01 ${TAG}`))[0].text).toContain("Linked");
  expect((await s.say("/link GOODcode01", 8))[0].text).toContain("did not work");
});
test("R3 a code expires after 10 minutes", async () => {
  const s = setup(); s.enclave.issue("GOODcode02"); s.clock.advance(600_001);
  expect((await s.say("/link GOODcode02"))[0].text).toContain("did not work");
});
test("R3 five wrong tries per chat per hour, then silence, even for a good code; other chats unaffected; resets after an hour", async () => {
  const s = setup(); s.enclave.issue("GOODcode03");
  for (let i = 0; i < 5; i++) expect((await s.say(`/link BAD${i}wrong`))[0].text).toContain("did not work");
  expect(await s.say("/link GOODcode03")).toEqual([]);
  expect((await s.say("/link GOODcode03", 9))[0].text).toContain("Linked");
  s.clock.advance(3_600_001); s.enclave.issue("GOODcode04");
  expect((await s.say("/link GOODcode04"))[0].text).toContain("Linked");
});
test("up to 3 accounts per chat; the same browser tag is not linked twice", async () => {
  const s = setup();
  for (const [i, c] of ["GOODaaaa01", "GOODaaaa02", "GOODaaaa03", "GOODaaaa04"].entries()) {
    s.enclave.issue(c); const r = (await s.say(`/link ${c} ${String(i).repeat(64)}`))[0].text;
    expect(r).toContain(i < 3 ? "Linked" : "3 accounts");
  }
  s.enclave.issue("GOODbbbb01"); expect((await s.say(`/link GOODbbbb01 ${"0".repeat(64)}`, 7))[0].text).toContain("3 accounts");
  const t = setup(); t.enclave.issue("GOODcccc01"); t.enclave.issue("GOODcccc02");
  await t.say(`/link GOODcccc01 ${TAG}`); expect((await t.say(`/link GOODcccc02 ${TAG}`))[0].text).toContain("already linked");
  expect(t.enclave.codes.has("GOODcccc02")).toBe(true);
});
