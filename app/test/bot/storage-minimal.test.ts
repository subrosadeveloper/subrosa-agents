import { expect, test } from "bun:test";
import { setup, TAG } from "./helpers";
test("R4 a scripted session stores only chat id, random link id, optional salted tag, timestamp; logs hold no ids or text", async () => {
  const s = setup(); s.enclave.issue("GOODcode01");
  const secret = "0x" + "ab".repeat(20);
  await s.say(`/link GOODcode01 ${TAG}`); await s.say("/status"); await s.say(`hello ${secret} @someone +15551234567`); await s.say("/mandate");
  const rows = await s.store.allLinks();
  expect(rows).toHaveLength(1);
  expect(Object.keys(rows[0]).sort()).toEqual(["chatId", "createdAt", "linkId", "tag"]);
  expect(rows[0].linkId).toMatch(/^link/);
  const dump = JSON.stringify(rows) + s.logs.join("\n");
  for (const bad of [secret, "someone", "5551234567", "hello", "GOODcode01", "/status"]) expect(dump.includes(bad)).toBe(false);
  expect(s.logs.join("\n").includes("7")).toBe(false);
  expect(s.logs.every((l) => /^[a-z ]+$/.test(l))).toBe(true);
});
test("R4 the salted tag is opaque: the bot has no address or master field anywhere", async () => {
  const s = setup(); s.enclave.issue("GOODcode01"); await s.say(`/link GOODcode01 ${TAG}`);
  expect(JSON.stringify(await s.store.allLinks())).not.toMatch(/0x[0-9a-f]{40}/i);
  expect((await s.say(`/link GOODcode01 0x${"ab".repeat(20)}`))[0].text).toContain("did not work"); // an address is not a valid tag
});
