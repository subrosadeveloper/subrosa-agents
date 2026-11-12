import { expect, test } from "bun:test";
import { ask, cfg } from "./helpers";
test("R6 header only trusted from the proxy range", async () => {
  expect((await (await ask({ "CF-IPCountry": "DE" }, "10.9.9.9")).json()).allowed).toBe(true);
  expect((await (await ask({ "CF-IPCountry": "DE" }, "127.0.0.1")).json()).allowed).toBe(true);
  expect((await (await ask({ "CF-IPCountry": "DE" }, "203.0.113.5")).json()).allowed).toBe(false);
  expect((await (await ask({ "CF-IPCountry": "DE" }, "11.0.0.1")).json()).allowed).toBe(false);
  expect((await (await ask({}, "10.9.9.9")).json()).allowed).toBe(false);
  expect((await (await ask({ "CF-IPCountry": "DE" }, "10.9.9.9", { ...cfg, trustedProxies: [] })).json()).allowed).toBe(false);
});
