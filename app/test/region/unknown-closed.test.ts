import { expect, test } from "bun:test";
import { ask, cfg } from "./helpers";
import { countryFrom } from "../../src/region/index";
test("R2 unknown is closed", async () => {
  for (const h of [{}, { "CF-IPCountry": "" }, { "CF-IPCountry": "XX" }, { "CF-IPCountry": "T1" }, { "CF-IPCountry": "zz!9" }, { "CF-IPCountry": "usa" }])
    expect((await (await ask(h as any)).json()).allowed).toBe(false);
});
test("R2 db miss and lookup error are closed", async () => {
  const req = new Request("http://x/");
  const miss = { ...cfg, mode: "db" as const, lookup: () => undefined };
  const boom = { ...cfg, mode: "db" as const, lookup: () => { throw new Error("x"); } };
  expect((await (await ask({}, "8.8.8.8", miss)).json()).allowed).toBe(false);
  expect((await (await ask({}, "8.8.8.8", boom)).json()).allowed).toBe(false);
  expect(countryFrom(req, "db", { peerIp: "8.8.8.8", lookup: () => "DE" })).toBe("DE");
});
