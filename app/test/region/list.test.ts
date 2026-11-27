import { expect, test } from "bun:test";
import { ask } from "./helpers";
test("R1 closed list closed, open codes open through the service", async () => {
  for (const c of "US CA GB CH AE SG CU IR KP SY RU BY CN UA VE SD MM".split(" "))
    expect((await (await ask({ "CF-IPCountry": c })).json()).allowed).toBe(false);
  for (const c of "DE FR NL SE NO JP KR AU NZ BR MX AR IN ZA IE ES IT PT PL AT".split(" "))
    expect((await (await ask({ "CF-IPCountry": c })).json()).allowed).toBe(true);
});
