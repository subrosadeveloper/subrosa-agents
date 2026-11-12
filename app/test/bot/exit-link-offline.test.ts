import { expect, test } from "bun:test";
import { setup } from "./helpers";
test("R7 /exit answers from config with the enclave down and without any enclave call", async () => {
  const s = setup(); s.enclave.down = true;
  const t = (await s.say("/exit"))[0].text;
  expect(t).toContain("https://app.example.org/exit"); expect(t).toContain("https://app.example.org/guide");
  expect(s.enclave.calls).toEqual([]);
  expect((await s.say("/exit@SubrosaBot"))[0].text).toContain("/exit");
});
test("group chats get no reply", async () => {
  const s = setup(); expect(await s.say("/exit", -5, "group")).toEqual([]); expect(await s.say("/start", -5, "supergroup")).toEqual([]);
});
