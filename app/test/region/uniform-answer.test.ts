import { expect, test } from "bun:test";
import { ask } from "./helpers";
import { LIST_VERSION } from "../../../sdk/src/geofence";
test("R5 every closed reason gives the same body", async () => {
  const bodies = new Set<string>();
  for (const h of [{ "CF-IPCountry": "US" }, { "CF-IPCountry": "KP" }, { "CF-IPCountry": "MM" }, {}, { "CF-IPCountry": "XX" }, { "CF-IPCountry": "T1" }]) {
    const r = await ask(h as any);
    expect(r.status).toBe(200);
    bodies.add(await r.text());
  }
  expect([...bodies]).toEqual([JSON.stringify({ allowed: false, listVersion: LIST_VERSION })]);
});
