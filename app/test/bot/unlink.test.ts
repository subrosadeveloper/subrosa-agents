import { expect, test } from "bun:test";
import { setup } from "./helpers";
import { keyExpiring, statementReady } from "../../src/bot/push";
test("R6 /unlink removes the rows and the enclave mapping; pushes stop", async () => {
  const s = setup(); s.enclave.issue("GOODcode01"); s.enclave.issue("GOODcode02"); s.enclave.issue("GOODcode03");
  await s.say("/link GOODcode01"); await s.say("/link GOODcode02"); await s.say("/link GOODcode03", 8);
  expect(await statementReady("2026-11-10", s.deps)).toHaveLength(2);
  expect((await s.say("/unlink"))[0].text).toContain("unlinked");
  expect(await s.store.links(7)).toEqual([]);
  expect(s.enclave.links.size).toBe(1);
  const p = await statementReady("2026-11-10", s.deps);
  expect(p.map((m) => m.chatId)).toEqual([8]);
  expect((await keyExpiring(s.deps, new Set())).every((m) => m.chatId === 8)).toBe(true);
  expect((await s.say("/status"))[0].text).toContain("No account is linked");
});
test("R6 pushes: statement text names the day only; key expiry fires once", async () => {
  const s = setup(); s.enclave.issue("GOODcode01"); await s.say("/link GOODcode01");
  expect((await statementReady("2026-11-10", s.deps))[0].text).toContain("Your statement for 2026-11-10 is ready");
  const sent = new Set<string>();
  expect((await keyExpiring(s.deps, sent))).toHaveLength(1);
  expect((await keyExpiring(s.deps, sent))).toHaveLength(0);
});
test("R6 enclave down during /unlink: local rows still go", async () => {
  const s = setup(); s.enclave.issue("GOODcode01"); await s.say("/link GOODcode01");
  s.enclave.unlink = async () => { throw new Error("down"); };
  await s.say("/unlink"); expect(await s.store.allLinks()).toEqual([]);
});
