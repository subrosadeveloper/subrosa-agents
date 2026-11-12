import { expect, test } from "bun:test";
import { setup } from "./helpers";
test("R2 pause and exit are links to the configured https origin; no command calls a state-changing enclave route", async () => {
  const s = setup(); s.enclave.issue("GOODcode01"); await s.say("/link GOODcode01");
  s.enclave.calls.length = 0;
  const pause = (await s.say("/pause"))[0].text, exit = (await s.say("/exit"))[0].text;
  expect(pause).toContain("https://app.example.org/status");
  expect(exit).toContain("https://app.example.org/exit");
  for (const c of ["/start", "/status", "/mandate", "/pause", "/exit", "/withdraw", "/trade 5", "/setmandate x"]) await s.say(c);
  expect(s.enclave.calls.filter((c) => c !== "status")).toEqual([]);
  expect(await s.say("/pause", 1, "private")).toHaveLength(1);
});
