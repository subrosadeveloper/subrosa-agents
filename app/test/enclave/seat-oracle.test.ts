// Rescore 10, ADM-2 (fixed): a caller with no key must get the same answer on the two agents routes whether or not
// the address has a seat. Before the fix an unsigned POST with the body `{}` was 401 for every seated master and 400
// for every other address, a free seat oracle. Mocks only; nothing talks to a chain or a venue.
import { expect, test } from "bun:test";
import { CountingSealer } from "./admission-model";
import { api, makeEnv, newUser, onboard, TEST_T0 } from "./helpers";

async function world() {
  const env = await makeEnv({ sealer: new CountingSealer(new Uint8Array(32).fill(3)), persist: true });
  const w = { env, t: TEST_T0 + 1_000, app: null as unknown as ReturnType<typeof api> };
  w.app = api(env, () => w.t);
  const seated: string[] = [], strangers: string[] = [];
  for (let i = 0; i < 6; i++) {
    const u = newUser();
    expect((await onboard(w.app, env, u)).active.status).toBe(200);
    seated.push(u.address.toLowerCase());
    strangers.push(newUser().address.toLowerCase());
    w.t += 100;
  }
  w.t += 2_000;
  return { w, seated, strangers };
}
const probe = async (w: { app: { fetch: (r: Request) => Response | Promise<Response> } }, master: string, route: string, raw: string, headers: Record<string, string> = {}) => {
  const r = await w.app.fetch(new Request(`http://enclave/v1/masters/${master}/${route}`, { method: "POST", body: raw, headers: { "content-type": "application/json", ...headers } }));
  return `${r.status} ${JSON.stringify(await r.json())}`;
};
const BODIES = ["{}", "", "not json", "[]", "null", `{"venue":"nowhere"}`, `{"venue":"hl-tradexyz","extra":1}`, `{"venue":"hl-tradexyz"}`, `{"venue":"hl-kinetiq","accountIndex":77}`];
const BAD_MAC = { "x-subrosa-mac": "00".repeat(32), "x-subrosa-epoch": "1", "x-subrosa-ts": String(TEST_T0) };

test("ADM-2: every keyless body gets the same answer for a seated master and a stranger, on both agents routes", async () => {
  const { w, seated, strangers } = await world();
  for (const route of ["agents", "agents/active"]) for (const raw of BODIES) for (const h of [{}, BAD_MAC]) {
    w.t += 2_000; // the bucket refills, so no answer is a 429
    const answers = new Set<string>();
    for (const m of [...seated, ...strangers]) answers.add(await probe(w, m, route, raw, h));
    expect([...answers], `${route} ${JSON.stringify(raw)} ${Object.keys(h).length ? "bad mac" : "no mac"}`).toHaveLength(1);
  }
});

test("ADM-2: the exploit's probe (`{}`) no longer classifies anyone", async () => {
  const { w, seated, strangers } = await world();
  w.t += 2_000;
  expect(await probe(w, seated[0]!, "agents", "{}")).toBe(await probe(w, strangers[0]!, "agents", "{}"));
  expect((await probe(w, seated[1]!, "agents", "{}")).startsWith("400")).toBe(true);
});

// Rescore 11 (ADM-2 residual): past the schema the two kinds also parted ways. A seated master's keyless request was
// answered 401 in admission and never reached the region gate, the ticket checks or the signature recovery. Now it
// takes the stranger's whole path: same answer from every step, same recoveries.
async function regionWorld() {
  const env = await makeEnv({ sealer: new CountingSealer(new Uint8Array(32).fill(3)), persist: true });
  const w = { env, t: TEST_T0 + 1_000, country: "DE", recoveries: 0, app: null as unknown as ReturnType<typeof api> };
  w.app = api(env, () => w.t, { mode: "db", trustedProxies: [], lookup: () => w.country }, {
    recover: async (a: any) => { w.recoveries++; const { recoverMessageAddress } = await import("viem"); return recoverMessageAddress(a); },
  } as any);
  const seated: string[] = [], strangers: string[] = [];
  for (let i = 0; i < 4; i++) {
    const u = newUser();
    expect((await onboard(w.app, env, u)).active.status).toBe(200);
    seated.push(u.address.toLowerCase());
    strangers.push(newUser().address.toLowerCase());
    w.t += 100;
  }
  w.t += 5_000;
  return { w, seated, strangers };
}
const ACTIVE = JSON.stringify({ ticket: "x", signature: `0x${"11".repeat(65)}`, reqKey: `0x${"22".repeat(32)}` });
const AGENTS = JSON.stringify({ venue: "hl-tradexyz" });

test("ADM-2 residual: schema-valid keyless requests get one answer and cost the same recoveries, from any region", async () => {
  const { w, seated, strangers } = await regionWorld();
  for (const country of ["DE", "US"]) for (const [route, body] of [["agents", AGENTS], ["agents/active", ACTIVE]] as const) {
    const HEADERS: Record<string, string>[] = [{}, BAD_MAC, { "x-subrosa-ts": "", "x-subrosa-sig": `0x${"11".repeat(32)}${"22".repeat(32)}1b` }];
    for (const h of HEADERS) {
      w.country = country;
      const answers = new Set<string>(), costs = new Set<number>();
      for (const m of [...seated, ...strangers]) {
        w.t += 5_000;
        const hh = "x-subrosa-sig" in h ? { ...h, "x-subrosa-ts": String(w.t) } : h;
        const before = w.recoveries;
        answers.add(await probe(w, m, route, body, hh));
        costs.add(w.recoveries - before);
      }
      const label = `${country} ${route} ${Object.keys(h).join(",") || "no headers"}`;
      expect([...answers], label).toHaveLength(1);
      expect([...costs], label).toHaveLength(1);
    }
  }
});
