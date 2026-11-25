// The admission step, route by route, on the real API: the newcomer path (signature, units, ticket, venue confirm,
// seat) and the owner path (MAC alone: epoch, window, floor, ring, the seat's own buckets). Each test names the old
// finding or rule it stands for; the randomised version of the same claims is admission-model.test.ts (P1 to P6).
// Fixed clock: nothing here reads the wall clock.
import { describe, expect, test } from "bun:test";
import { recoverMessageAddress, verifyTypedData } from "viem";
import { AUTH_WINDOW_MS, httpConfirmer, type AdmissionStats } from "../../src/enclave/api";
import { MemorySealer } from "../../src/enclave/sealer";
import { TICKET_TTL_MS } from "../../src/enclave/seats";
import { CountingSealer } from "./admission-model";
import { api, DAY, makeEnv, MIN, newUser, onboard, owned, reqKeyOf, seat, signed, TEST_BOOT, TEST_T0, type Env } from "./helpers";

const QD = { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" };
const ROOT = new Uint8Array(32).fill(3);

/** An API on a clock the test moves, with every recovery, verification and derivation counted. */
async function world(o: { nMax?: number; sealer?: CountingSealer } = {}) {
  const sealer = o.sealer ?? new CountingSealer(ROOT);
  const env = await makeEnv({ sealer, persist: true, nMax: o.nMax });
  const w = { env, sealer, t: TEST_T0 + 1_000, rec: 0, drv: 0, loops: 0, stats: (() => ({ newcomerUnits: 0, relayTokens: 0, epochBoot: "" })) as () => AdmissionStats,
    app: null as unknown as ReturnType<typeof api> };
  w.app = api(env, () => w.t, undefined, {
    recover: (a) => { w.rec++; return recoverMessageAddress(a); }, verifyTyped: (a) => { w.rec++; return verifyTypedData(a); },
    work: (k, n) => { if (k === "derive") w.drv += n; else w.loops += n; }, onStats: (r) => { w.stats = r; } });
  return w;
}
type W = Awaited<ReturnType<typeof world>>;
const base = (u: { address: string }) => `/v1/masters/${u.address}`;
const at = (w: W) => ({ ts: w.t });
const join = async (w: W, u = newUser()) => { const r = await onboard({ fetch: (q) => w.app.fetch(q) }, w.env, u); expect(r.active.status).toBe(200); return u; };
/** onboard() stamps requests with the helpers' own counter; these tests run on their own clock. */
async function onboardAt(w: W, u = newUser(), venue: "hl-tradexyz" | "arcus" | "rhc-spot" = "hl-tradexyz") {
  const ask = await signed(w.app, u, "POST", `${base(u)}/agents`, { venue }, at(w));
  const reply = (await ask.clone().json()) as Record<string, any>;
  if (!ask.ok) return { u, ask, active: ask, reply, key: Buffer.alloc(0) };
  const key = Buffer.from(u.address.slice(2).padEnd(64, "7"), "hex");
  const signature = reply.typedData ? await u.signTypedData(reply.typedData) : `0x${"11".repeat(65)}`;
  const active = await signed(w.app, u, "POST", `${base(u)}/agents/active`, { ticket: reply.ticket, signature, reqKey: `0x${key.toString("hex")}` }, at(w));
  return { u, ask, active, reply, key };
}
const own = (w: W, u: { address: string }, key: Buffer, method: string, route: string, body?: unknown, o: { ts?: number; epoch?: string } = {}) =>
  owned(w.app, u.address, method, `${base(u)}/${route}`, body, { key, ts: o.ts ?? ++w.t, epoch: o.epoch, noRetry: true });
void join;

describe("the newcomer path", () => {
  test("asking for an agent key stores nothing, in memory or sealed, however often it is asked (EV-1t, IND7-1)", async () => {
    const w = await world();
    for (let i = 0; i < 40; i++) {
      const u = newUser();
      const r = await signed(w.app, u, "POST", `${base(u)}/agents`, { venue: i % 2 ? "arcus" : "hl-tradexyz" }, at(w));
      expect(r.status).toBe(200);
      const j = (await r.json()) as Record<string, unknown>;
      expect(typeof j.ticket).toBe("string");
      expect(Object.keys(j).sort()).toEqual([i % 2 ? "publicKeyHex" : "agentAddress", "ticket", "typedData", "validUntilMs"].sort());
      w.t += 50; // 2 units each: 20 a second is inside the newcomer bucket
    }
    expect(w.sealer.writes).toBe(0);
    expect(w.sealer.blobCount).toBe(0);
    expect(w.env.vault.stats()).toEqual({ seats: 0 });
    expect(w.env.runner.master("0x0")).toBeUndefined();
  });

  test("the same request at the same time gives the same agent: the call is a pure function, so a replay is harmless", async () => {
    const w = await world(), u = newUser();
    const a = await (await signed(w.app, u, "POST", `${base(u)}/agents`, { venue: "hl-tradexyz" }, at(w))).json() as any;
    const b = await (await signed(w.app, u, "POST", `${base(u)}/agents`, { venue: "hl-tradexyz" }, at(w))).json() as any;
    expect(b).toEqual(a);
    w.t += 1;
    const c = await (await signed(w.app, u, "POST", `${base(u)}/agents`, { venue: "hl-tradexyz" }, at(w))).json() as any;
    expect(c.agentAddress).not.toBe(a.agentAddress); // a new t is a new agent
  });

  test("an activation writes one seat and one runner record, after the venue said yes, with 3 units of work and one venue call", async () => {
    const w = await world();
    const { u, active, reply, key } = await onboardAt(w);
    expect(active.status).toBe(200);
    const j = (await active.json()) as any;
    expect(j.ok).toBe(true);
    expect(j.epoch).toMatch(new RegExp(`^${TEST_BOOT}\\.[0-9a-f]{8}\\.0$`));
    expect([w.rec, w.drv]).toEqual([3, 2]); // ask: 1 recovery + 1 derivation; activation: 2 recoveries + 1 derivation
    expect(w.env.poster.calls).toBe(1);
    expect(w.sealer.writes).toBe(2);
    expect((await w.sealer.list("seat/")).length).toBe(1);
    expect((await w.sealer.list("runner/")).length).toBe(1);
    expect(w.sealer.largestEver).toBeLessThanOrEqual(1_024);
    const rec = w.env.vault.record(u.address, "hl-tradexyz")!;
    expect(rec.address).toBe(reply.agentAddress);
    expect(rec.validUntilMs).toBe(reply.validUntilMs);
    expect(rec.validUntilMs! - w.t).toBeLessThanOrEqual(30 * DAY);
    expect(rec.validUntilMs! - w.t).toBeGreaterThanOrEqual(25 * DAY - 1);
    expect((await own(w, u, key, "GET", "status", undefined, { epoch: j.epoch })).status).toBe(200);
  });

  test("a venue that refuses leaves nothing behind: no seat, no record, no reservation (EV-5r)", async () => {
    const w = await world({ nMax: 1 });
    w.env.poster.refuse = "must_deposit";
    const r = await onboardAt(w);
    expect(r.active.status).toBe(502);
    expect(await r.active.json()).toEqual({ error: "venue_rejected", code: "must_deposit" });
    expect(w.sealer.writes).toBe(0);
    expect(w.env.vault.stats().seats).toBe(0);
    w.env.poster.refuse = undefined; w.t += 1_000;
    expect((await onboardAt(w)).active.status).toBe(200); // the one place was not left reserved
  });

  test("rhc-spot cannot produce a seat until a chain read shows the vault policy names the agent; there is no venue without a confirm", async () => {
    // the production confirmer with no chain reader wired, which is how main.ts builds it
    const calls: string[] = [];
    const c = httpConfirmer("testnet", { fetch: (async (u: string) => { calls.push(String(u)); return new Response("{}", { status: 500 }); }) as unknown as typeof fetch });
    const agent = "0x00000000000000000000000000000000000000aa", master = "0x00000000000000000000000000000000000000bb" as const;
    const ap = { body: null, signature: `0x${"11".repeat(65)}` as const, validUntilMs: 1 };
    expect(await c.confirm("rhc-spot", master, agent, ap)).toEqual({ ok: false, code: "rhc_policy_read_missing" });
    expect(calls).toEqual([]);
    // with a reader: only the agent the policy names, and a failed read confirms nothing
    const named = (a: string | null) => httpConfirmer("testnet", { rhcPolicyAgent: async () => a });
    expect((await named(agent.toUpperCase().replace("0X", "0x")).confirm("rhc-spot", master, agent, ap)).ok).toBe(true);
    expect((await named("0x00000000000000000000000000000000000000cc").confirm("rhc-spot", master, agent, ap)).ok).toBe(false);
    expect((await named(null).confirm("rhc-spot", master, agent, ap)).ok).toBe(false);
    expect((await httpConfirmer("testnet", { rhcPolicyAgent: async () => { throw new Error("rpc"); } }).confirm("rhc-spot", master, agent, ap))).toEqual({ ok: false, code: "chain_read_failed" });
    expect((await c.confirm("nowhere" as never, master, agent, ap)).ok).toBe(false);
    // hl and arcus: only the venue's own acceptance confirms
    const venue = (status: number, body: unknown) => httpConfirmer("testnet", { fetch: (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch });
    const hlAp = { ...ap, body: { nonce: 1 } };
    expect((await venue(200, { status: "ok" }).confirm("hl-tradexyz", master, agent, hlAp)).ok).toBe(true);
    expect((await venue(200, { status: "err", response: "Must deposit before performing actions" }).confirm("hl-tradexyz", master, agent, hlAp)).ok).toBe(false);
    expect((await venue(500, {}).confirm("hl-tradexyz", master, agent, hlAp)).ok).toBe(false);
    expect((await venue(403, { error: "address not on access whitelist" }).confirm("arcus", master, agent, hlAp)).ok).toBe(false);
    // over the API, with the confirmer refusing rhc-spot as production does
    const w = await world();
    w.env.poster.confirm = async (v) => { w.env.poster.calls++; return v === "rhc-spot" ? { ok: false, code: "rhc_policy_read_missing" } : { ok: true }; };
    const r = await onboardAt(w, newUser(), "rhc-spot");
    expect(r.ask.status).toBe(200);
    expect(r.reply.typedData).toBeNull();
    expect(r.active.status).toBe(502);
    expect(w.env.vault.stats().seats).toBe(0);
    expect(w.sealer.writes).toBe(0);
  });

  test("a ticket is refused when forged, expired, for another master or already used; a used agent can never be activated again (R2, P5)", async () => {
    const w = await world();
    const u = newUser(), v = newUser();
    const q = await (await signed(w.app, u, "POST", `${base(u)}/agents`, { venue: "hl-tradexyz" }, at(w))).json() as any;
    const sig = await u.signTypedData(q.typedData), reqKey = `0x${"5a".repeat(32)}`;
    const act = (who: typeof u, ticket: string, signature = sig) => signed(w.app, who, "POST", `${base(who)}/agents/active`, { ticket, signature, reqKey }, at(w));
    const [body, mac] = (q.ticket as string).split(".") as [string, string];
    const calls0 = w.env.poster.calls;
    expect((await act(u, `${body}.${mac.slice(0, -2)}AA`)).status).toBe(400);
    expect((await act(v, q.ticket, await v.signTypedData(q.typedData))).status).toBe(400); // another master's ticket
    expect((await act(u, q.ticket, await v.signTypedData(q.typedData))).status).toBe(400); // not the master's approval
    w.t += TICKET_TTL_MS + 1;
    expect(await (await act(u, q.ticket)).json()).toEqual({ error: "ticket_expired" });
    expect(w.env.poster.calls).toBe(calls0); // none of these reached a venue
    w.t -= 2;
    expect((await act(u, q.ticket)).status).toBe(200); // the last millisecond of its life
    // now an owner: the same ticket again is refused whoever sends it, signed or keyed
    expect((await act(u, q.ticket)).status).toBe(401); // a seat is judged by its MAC, never a signature
    const key = Buffer.from("5a".repeat(32), "hex");
    const again = await own(w, u, key, "POST", "agents/active", { ticket: q.ticket, signature: sig, reqKey });
    expect([again.status, await again.json()]).toEqual([409, { error: "ticket_used" }]);
    expect(w.env.poster.calls).toBe(calls0 + 1);
    // and after a restart on the same files
    const env2 = await makeEnv({ sealer: w.sealer, persist: true });
    const app2 = api(env2, () => w.t);
    expect((await signed(app2, u, "POST", `${base(u)}/agents/active`, { ticket: q.ticket, signature: sig, reqKey }, at(w))).status).toBe(401);
    expect(env2.vault.record(u.address, "hl-tradexyz")!.address).toBe(q.agentAddress);
  });

  test("two activations of one ticket started together: one venue call, one seat", async () => {
    const w = await world(), u = newUser();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    w.env.poster.confirm = async () => { w.env.poster.calls++; await gate; return { ok: true }; };
    const q = await (await signed(w.app, u, "POST", `${base(u)}/agents`, { venue: "hl-tradexyz" }, at(w))).json() as any;
    const bodyOf = async () => ({ ticket: q.ticket, signature: await u.signTypedData(q.typedData), reqKey: `0x${"5b".repeat(32)}` });
    const p1 = signed(w.app, u, "POST", `${base(u)}/agents/active`, await bodyOf(), { ts: w.t });
    const p2 = signed(w.app, u, "POST", `${base(u)}/agents/active`, await bodyOf(), { ts: w.t + 1 });
    await new Promise((r) => setTimeout(r, 30));
    release();
    const st = [(await p1).status, (await p2).status].sort();
    expect(st).toEqual([200, 409]);
    expect(w.env.poster.calls).toBe(1);
    expect(w.env.vault.stats().seats).toBe(1);
  });

  test("the newcomer bucket: 100 units at once, 6,000 a minute, taken before anything else and never given back; 429 carries retry-after", async () => {
    const w = await world(), u = newUser();
    let ok = 0, limited = 0;
    for (let i = 0; i < 60; i++) { const r = await signed(w.app, u, "POST", `${base(u)}/agents`, { venue: "hl-tradexyz" }, at(w)); if (r.status === 200) ok++; else if (r.status === 429) { limited++; expect(Number(r.headers.get("retry-after"))).toBeGreaterThanOrEqual(1); } }
    expect([ok, limited]).toEqual([50, 10]); // 2 units each
    const rec = w.rec;
    // junk pays too, and an empty bucket runs no recovery at all
    expect((await signed(w.app, u, "POST", `${base(u)}/agents`, { venue: "hl-tradexyz" }, { ts: w.t, sig: `0x${"11".repeat(65)}` })).status).toBe(429);
    expect(w.rec).toBe(rec);
    w.t += 1_000; // 100 units a second
    expect(Math.round(w.stats().newcomerUnits)).toBe(100);
    for (let i = 0; i < 33; i++) expect((await signed(w.app, u, "POST", `${base(u)}/agents/active`, { ticket: "a.b", signature: `0x${"11".repeat(65)}`, reqKey: `0x${"5c".repeat(32)}` }, at(w))).status).toBe(400); // 3 units each, refused at the ticket
    expect((await signed(w.app, u, "POST", `${base(u)}/agents`, { venue: "hl-tradexyz" }, at(w))).status).toBe(429);
    expect(w.rec).toBe(rec); // a forged ticket costs no recovery
    expect(w.env.logLines.filter((l) => l.startsWith("ALERT newcomers_refused")).length).toBe(1); // one alert line a minute
    expect(w.env.logLines.join("\n")).not.toContain(u.address.toLowerCase());
  });

  test("the relay bucket bounds approvals posted for masters with no seat, and a full enclave answers 503 before anything is posted (D39)", async () => {
    const w = await world({ nMax: 2 });
    w.env.poster.refuse = "must_deposit";
    let posted = 0, limited = 0;
    for (let i = 0; i < 40; i++) { const r = await onboardAt(w); if (r.active.status === 502) posted++; else if (r.active.status === 429) limited++; w.t += 50; }
    expect(posted).toBeLessThanOrEqual(32); // 30 a minute, plus the refill of these two seconds
    expect(posted).toBeGreaterThanOrEqual(30);
    expect(limited).toBe(40 - posted);
    expect(w.env.poster.calls).toBe(posted);
    w.env.poster.refuse = undefined; w.t += 2 * MIN;
    const a = await onboardAt(w); w.t += 100; const b = await onboardAt(w); w.t += 100;
    expect([a.active.status, b.active.status]).toEqual([200, 200]);
    const calls = w.env.poster.calls;
    const c = await onboardAt(w);
    expect(c.active.status).toBe(503);
    expect(await c.active.json()).toEqual({ error: "at_capacity" });
    expect(c.active.headers.get("retry-after")).toBe("60");
    expect(w.env.poster.calls).toBe(calls); // nothing was posted for it
    expect(w.env.logLines.some((l) => l.startsWith("ALERT seats_at_capacity"))).toBe(true);
    expect(w.env.logLines.some((l) => l.startsWith("ALERT seats_80_percent"))).toBe(true);
    // the two owners are untouched by the full enclave: status, the brake and a renewal all work (EV-1u, P6)
    expect((await own(w, a.u, a.key, "GET", "status")).status).toBe(200);
    expect((await own(w, a.u, a.key, "POST", "reduce-only", { on: true })).status).toBe(200);
    const q = await own(w, a.u, a.key, "POST", "agents", { venue: "hl-tradexyz" });
    expect(q.status).toBe(200);
    const qj = (await q.json()) as any;
    expect((await own(w, a.u, a.key, "POST", "agents/active", { ticket: qj.ticket, signature: await a.u.signTypedData(qj.typedData), reqKey: `0x${a.key.toString("hex")}` })).status).toBe(200);
  });

  test("a master with no seat gets 401 on every other route, with no recovery, no parse and nothing stored (r2-enclave-01)", async () => {
    const w = await world(), u = newUser();
    for (const [method, route, body] of [["GET", "status", undefined], ["POST", "reduce-only", { on: false }], ["POST", "mandate", { template: "quiet-dip", params: QD }], ["POST", "tg-link", {}]] as const) {
      const r = await signed(w.app, u, method, `${base(u)}/${route}`, body, at(w));
      expect([r.status, await r.json()]).toEqual([401, { error: "unauthorized" }]);
    }
    expect([w.rec, w.drv, w.sealer.writes]).toEqual([0, 0, 0]);
    expect(w.env.runner.master(u.address)).toBeUndefined();
    expect((await w.app.fetch(new Request(`http://enclave${base(u)}/withdraw`, { method: "POST" }))).status).toBe(404); // there is no exit route to gate
  });

  test("a malformed body never reaches a store, a seal or a venue, on either path (IND9-1, P4)", async () => {
    const w = await world();
    const o = await onboardAt(w);
    const huge: unknown[] = []; while (JSON.stringify(huge).length < 7_000) huge.push({});
    const writes = w.sealer.writes, calls = w.env.poster.calls;
    for (const who of ["newcomer", "owner"] as const) {
      for (const [route, body] of [["agents", { venue: "arcus", accountIndex: huge }], ["agents", { venue: "arcus", accountIndex: 255 }], ["agents", { venue: "hl-tradexyz", accountIndex: 1 }],
        ["agents", { venue: "hl-tradexyz", zz: 1 }], ["agents/active", { venue: "hl-tradexyz", signature: huge }], ["agents", []]] as const) {
        w.t += 100;
        const r = who === "owner" ? await own(w, o.u, o.key, "POST", route, body) : await signed(w.app, newUser(), "POST", `/v1/masters/${newUser().address}/${route}`, body, at(w));
        expect(r.status).toBe(who === "owner" ? 400 : 400);
      }
    }
    for (const [route, body] of [["reduce-only", { on: "yes" }], ["reduce-only", { on: true, zz: huge }], ["mandate", { template: 7, params: {} }], ["mandate", { template: "quiet-dip", params: { ...QD, zz: 1 } }], ["tg-link", { zz: 1 }]] as const) {
      expect((await own(w, o.u, o.key, "POST", route, body)).status).toBe(400);
    }
    expect(w.sealer.writes).toBe(writes);
    expect(w.env.poster.calls).toBe(calls);
    const big = await owned(w.app, o.u.address, "POST", `${base(o.u)}/reduce-only`, undefined, { key: o.key, ts: ++w.t, raw: JSON.stringify({ on: true, pad: "x".repeat(9_000) }) });
    expect(big.status).toBe(413);
  });
});

describe("the owner path", () => {
  test("an owner's request runs no recovery and no derivation, ever; a junk flood naming it costs one HMAC each and touches no counter (EV-1, EV-1r, R1)", async () => {
    const w = await world();
    const o = await onboardAt(w);
    const stranger = newUser();
    w.rec = 0; w.drv = 0;
    const units = w.stats().newcomerUnits;
    for (let i = 0; i < 300; i++) {
      // junk signatures, junk MACs, and a valid signature by someone else, all naming the owner
      const r = i % 3 === 0 ? await signed(w.app, stranger, "POST", `${base(o.u)}/reduce-only`, { on: false }, { ts: w.t, sig: `0x${"22".repeat(65)}` })
        : i % 3 === 1 ? await owned(w.app, o.u.address, "POST", `${base(o.u)}/reduce-only`, { on: false }, { key: Buffer.alloc(32, i), ts: w.t })
        : await w.app.fetch(new Request(`http://enclave${base(o.u)}/status`, { headers: { "x-subrosa-ts": String(w.t), "x-subrosa-sig": await stranger.signMessage({ message: "x" }) } }));
      expect([r.status, await r.json()]).toEqual([401, { error: "unauthorized" }]);
    }
    expect([w.rec, w.drv]).toEqual([0, 0]);
    expect(w.stats().newcomerUnits).toBe(units); // outside the agents routes no global counter moves
    // straight after the flood the owner's brake and status answer at once, and the brake holds
    expect((await own(w, o.u, o.key, "POST", "reduce-only", { on: true })).status).toBe(200);
    const s = await own(w, o.u, o.key, "GET", "status");
    expect(s.status).toBe(200);
    expect(((await s.json()) as any).killed).toBe(true);
    expect([w.rec, w.drv]).toEqual([0, 0]);
    expect(w.loops).toBeLessThanOrEqual(64 * 2);
  });

  test("a request with no seat and a wrong MAC for a seat look the same on the agents routes: 401 while the bucket has units, 429 when it is empty", async () => {
    const w = await world();
    const o = await onboardAt(w);
    w.t += 2_000;
    const ghost = newUser();
    const junk = (who: { address: string }) => owned(w.app, who.address, "POST", `${base(who)}/agents`, { venue: "hl-tradexyz" }, { key: Buffer.alloc(32, 9), ts: w.t });
    const seen: number[][] = [];
    for (const who of [ghost, o.u]) {
      w.t += 2_000; // a full bucket for each
      const st: number[] = [];
      for (let i = 0; i < 55; i++) st.push((await junk(who)).status);
      seen.push(st);
    }
    expect(seen[1]).toEqual(seen[0]!); // 50 x 401, then 429: the answer does not say which address has a seat
    expect(seen[0]!.filter((x) => x === 401).length).toBe(50);
    // the real owner is not behind that bucket: its renewal request is answered while it is empty
    expect((await own(w, o.u, o.key, "POST", "agents", { venue: "hl-tradexyz" })).status).toBe(200);
  });

  test("the clock steps back (seed 1019): an owner whose own timestamps never repeat keeps its brake; only a byte-identical copy is refused, and a step past the window is one stale_ts with a new epoch", async () => {
    const w = await world();
    const o = await onboardAt(w);
    const brake = (ts: number) => own(w, o.u, o.key, "POST", "reduce-only", { on: true }, { ts });
    const t0 = w.t + 600_000; // well after the start time: the steps back below stay above the start floor
    w.t = t0;
    expect((await brake(t0 + 5)).status).toBe(200);
    w.t = t0 - 9_000; // the operator steps the clock back, inside the window
    // the copy of the accepted request (same ts, body and epoch: the same bytes) is a replay, whoever sends it
    const copy = await brake(t0 + 5);
    expect([copy.status, await copy.json()]).toEqual([401, { error: "unauthorized" }]);
    // the owner's next request carries its next timestamp: accepted on the first try, though it is ahead of the clock
    expect((await brake(t0 + 6)).status).toBe(200);
    expect((await own(w, o.u, o.key, "GET", "status", undefined, { ts: t0 + 7 })).status).toBe(200);
    // a step back past the window: one stale_ts that names a new epoch and the enclave's time; under the new epoch
    // the owner starts again from that time and is accepted, with timestamps below ones it used before
    w.t = t0 - 120_000;
    const stale = await brake(t0 + 8);
    const j = (await stale.json()) as { error: string; now: number; epoch: string; after: number };
    expect([stale.status, j.error, j.now]).toEqual([401, "stale_ts", t0 - 120_000]);
    expect((await own(w, o.u, o.key, "POST", "reduce-only", { on: true }, { ts: Math.max(j.now, j.after + 1), epoch: j.epoch })).status).toBe(200);
  });

  test("replay: a request is accepted once; the ring's floor covers what the ring dropped; nothing moves the floor but the owner's own requests (R9, EV-3)", async () => {
    const w = await world();
    const o = await onboardAt(w);
    const send = (ts: number) => own(w, o.u, o.key, "POST", "reduce-only", { on: true }, { ts });
    const t1 = ++w.t;
    expect((await send(t1)).status).toBe(200);
    expect([(await send(t1)).status, await (await send(t1)).json()]).toEqual([401, { error: "unauthorized" }]);
    for (let i = 0; i < 70; i++) expect((await send(++w.t)).status).toBe(200); // the ring holds 64
    const again = await send(t1); // long out of the ring: the floor refuses it
    expect(again.status).toBe(401);
    expect(((await again.json()) as any).error).toBe("stale_ts");
    expect(w.env.vault.seats.get(o.u.address.toLowerCase())!.ringN).toBe(64);
    // a different body at the same ts is a different request
    const t2 = ++w.t;
    expect((await own(w, o.u, o.key, "POST", "reduce-only", { on: true }, { ts: t2 })).status).toBe(200);
    expect((await own(w, o.u, o.key, "GET", "status", undefined, { ts: t2 })).status).toBe(200);
  });

  test("the window is 60 s either side; a refused request says stale_ts with the enclave's time, and one stamped ahead can never pass later", async () => {
    const w = await world();
    const o = await onboardAt(w);
    const m = o.u.address.toLowerCase(), seatOf = () => w.env.vault.seats.get(m)!;
    w.t += 10_000;
    expect((await own(w, o.u, o.key, "GET", "status", undefined, { ts: w.t + AUTH_WINDOW_MS })).status).toBe(200);
    expect((await own(w, o.u, o.key, "GET", "status", undefined, { ts: w.t - 1 })).status).toBe(200);
    const old = await own(w, o.u, o.key, "GET", "status", undefined, { ts: w.t - AUTH_WINDOW_MS - 1 });
    expect(old.status).toBe(401);
    const oj = (await old.json()) as any;
    expect([oj.error, oj.now]).toEqual(["stale_ts", w.t]);
    expect(typeof oj.epoch).toBe("string");
    // stamped 61 s ahead: refused, and the seat's epoch moves on so the same bytes are dead for good
    const ahead = w.t + AUTH_WINDOW_MS + 1_000, e0 = `${TEST_BOOT}.${seatOf().nonce}.0`;
    const r = await own(w, o.u, o.key, "POST", "reduce-only", { on: false }, { ts: ahead, epoch: e0 });
    expect(r.status).toBe(401);
    const e1 = ((await r.json()) as any).epoch;
    expect(e1).toBe(`${TEST_BOOT}.${seatOf().nonce}.1`);
    w.t += 5_000; // now inside its window
    expect((await own(w, o.u, o.key, "POST", "reduce-only", { on: false }, { ts: ahead, epoch: e0 })).status).toBe(401);
    expect((await own(w, o.u, o.key, "POST", "reduce-only", { on: true }, { epoch: e1 })).status).toBe(200); // the owner's next try, with what it was told
    expect(w.env.runner.master(m)!.userBrake).toBe(true);
  });

  test("across a restart nothing sent before it is accepted: the epoch names the boot, and the floor is the start time (D40)", async () => {
    const sealer = new CountingSealer(ROOT);
    const w = await world({ sealer });
    const o = await onboardAt(w);
    const m = o.u.address.toLowerCase();
    const path = `${base(o.u)}/reduce-only`, ts = w.t + 30_000; // a client whose clock runs 30 s ahead
    const epoch0 = `${TEST_BOOT}.${w.env.vault.seats.get(m)!.nonce}.0`;
    expect((await owned(w.app, m, "POST", path, { on: false }, { key: o.key, ts, epoch: epoch0 })).status).toBe(200);
    // restart on the same files, another boot
    const env2 = await makeEnv({ sealer, persist: true });
    let t = w.t + 1_000;
    const app2 = api(env2, () => t, undefined, { bootId: "00000000000000bb" });
    const replay = await owned(app2, m, "POST", path, { on: false }, { key: o.key, ts, epoch: epoch0 }); // byte for byte, still inside its window
    expect(replay.status).toBe(401);
    const j = (await replay.json()) as any;
    expect(j.error).toBe("stale_ts");
    expect(j.epoch).toBe(`00000000000000bb.${env2.vault.seats.get(m)!.nonce}.0`);
    expect(j.after).toBe(t);
    // the owner's second try, with the epoch it was told, succeeds: one retry after a restart
    expect((await owned(app2, m, "POST", path, { on: true }, { key: o.key, ts: j.after + 1, epoch: j.epoch })).status).toBe(200);
    // the right epoch with a ts at or below the start time is still refused
    expect((await owned(app2, m, "POST", path, { on: true }, { key: o.key, ts: j.after, epoch: j.epoch })).status).toBe(401);
    void t;
  });

  test("the seat's own buckets: 20 requests a minute, 6 state changes of them, 4 renewals a day; engaging the brake is never counted (EV-5)", async () => {
    const w = await world();
    const a = await onboardAt(w); w.t += 1_000; const b = await onboardAt(w);
    const run = async (n: number, f: () => Promise<Response>) => { const out: number[] = []; for (let i = 0; i < n; i++) out.push((await f()).status); return out; };
    // 6 lifts, then 429; the brake itself still engages, 500 times over
    expect((await run(8, () => own(w, a.u, a.key, "POST", "reduce-only", { on: false }))).filter((s) => s === 200).length).toBe(6);
    expect((await run(3, () => own(w, a.u, a.key, "POST", "mandate", { template: "quiet-dip", params: QD }))).every((s) => s === 429)).toBe(true);
    expect((await run(500, () => own(w, a.u, a.key, "POST", "reduce-only", { on: true }))).every((s) => s === 200)).toBe(true);
    // status: what is left of the 20 (8 lifts and 3 mandates each took one)
    const st = await run(25, () => own(w, a.u, a.key, "GET", "status"));
    expect(st.filter((s) => s === 200).length).toBe(20 - 8 - 3);
    expect(st.at(-1)).toBe(429);
    // another seat is not behind any of that (EV-1s, P6)
    expect((await own(w, b.u, b.key, "POST", "reduce-only", { on: false })).status).toBe(200);
    expect((await run(19, () => own(w, b.u, b.key, "GET", "status"))).every((s) => s === 200)).toBe(true);
    // renewals: 4 asks a day
    w.rec = 0; w.drv = 0;
    expect(await run(6, () => own(w, b.u, b.key, "POST", "agents", { venue: "hl-tradexyz" }))).toEqual([200, 200, 200, 200, 429, 429]);
    expect([w.rec, w.drv]).toEqual([0, 4]); // one derivation each, no recovery
    w.t += MIN;
    expect((await own(w, a.u, a.key, "GET", "status")).status).toBe(200); // refilled by the clock
  });

  test("a renewal replaces the agent only after the venue accepted it, rotates the request key, and costs no global budget (r2-enclave-02)", async () => {
    const w = await world();
    const o = await onboardAt(w);
    const m = o.u.address.toLowerCase(), first = w.env.vault.record(m, "hl-tradexyz")!;
    // strangers spend both global buckets
    w.env.poster.refuse = "must_deposit";
    for (let i = 0; i < 45; i++) { await onboardAt(w); w.t += 40; }
    expect(w.stats().relayTokens).toBeLessThan(1);
    const ask = async () => (await (await own(w, o.u, o.key, "POST", "agents", { venue: "hl-tradexyz" })).json()) as any;
    const q1 = await ask();
    const newKey = Buffer.alloc(32, 0x6d);
    const act = async (q: any, key: Buffer) => own(w, o.u, o.key, "POST", "agents/active", { ticket: q.ticket, signature: await o.u.signTypedData(q.typedData), reqKey: `0x${key.toString("hex")}` });
    expect((await act(q1, newKey)).status).toBe(502); // the venue refuses this one
    expect(w.env.vault.record(m, "hl-tradexyz")).toEqual(first); // the working agent is still in place
    expect((await own(w, o.u, o.key, "GET", "status")).status).toBe(200); // and so is the old key
    w.env.poster.refuse = undefined;
    const writes = w.sealer.writes;
    w.rec = 0; w.drv = 0;
    const q2 = await ask();
    expect((await act(q2, newKey)).status).toBe(200);
    expect([w.rec, w.drv]).toEqual([1, 2]); // ask: a derivation; activation: a derivation and the approval's verification
    expect(w.sealer.writes - writes).toBe(1); // the seat, at most 1 KB; the runner record does not change
    const now = w.env.vault.record(m, "hl-tradexyz")!;
    expect(now.address).toBe(q2.agentAddress);
    expect(now.address).not.toBe(first.address);
    expect(now.seq).toBeGreaterThan(first.seq);
    expect((await own(w, o.u, o.key, "GET", "status")).status).toBe(401); // the old request key is out
    expect((await own(w, o.u, newKey, "GET", "status")).status).toBe(200);
    expect((await act(q1, newKey)).status).toBe(401); // sent under the old key
    const stale = await own(w, o.u, newKey, "POST", "agents/active", { ticket: q1.ticket, signature: await o.u.signTypedData(q1.typedData), reqKey: `0x${newKey.toString("hex")}` });
    expect(await stale.json()).toEqual({ error: "ticket_used" }); // older than the seat's agent: never activated again
  });

  test("a seal that fails is not acknowledged: the brake answers 500, and the next change writes it", async () => {
    const w = await world();
    const o = await onboardAt(w);
    w.sealer.failNext = true;
    expect((await own(w, o.u, o.key, "POST", "reduce-only", { on: true })).status).toBe(500);
    expect(w.env.runner.killed(o.u.address)).toBe(true); // in memory the brake holds at once
    expect((await own(w, o.u, o.key, "POST", "reduce-only", { on: false })).status).toBe(200);
    expect((await makeEnv({ sealer: w.sealer, persist: true })).runner.master(o.u.address.toLowerCase())!.userBrake).toBe(false);
  });

  test("the helpers' own onboarding path gives an owner (used by the other enclave tests)", async () => {
    const env: Env = await makeEnv({ sealer: new MemorySealer(ROOT) });
    const u = newUser();
    await seat(env, u.address, TEST_T0);
    expect(reqKeyOf(u.address)!.length).toBe(32);
    expect((await signed(api(env), u, "GET", `/v1/masters/${u.address}/status`)).status).toBe(200);
  });
});

describe("structure", () => {
  test("a seat is written in one place: after confirm(), in the activation route", async () => {
    const src = await Bun.file(new URL("../../src/enclave/api.ts", import.meta.url)).text();
    expect(src.match(/seats\.admit\(/g)!.length).toBe(1);
    expect(src.match(/\.confirm\.confirm\(/g)!.length).toBe(1);
    expect(src.indexOf(".confirm.confirm(")).toBeLessThan(src.indexOf("seats.admit("));
    const ownerCheck = src.slice(src.indexOf("const ownerAuth ="), src.indexOf("const admitted ="));
    expect(ownerCheck.length).toBeGreaterThan(1_000);
    expect(/recover\(|verifyTyped\(|agentId\(/.test(ownerCheck)).toBe(false); // no recovery or derivation in the owner check or the admission step
    for (const gone of ["slowLane", "keyedLane", "preAuthTake", "failKeys", "sealSlots", "armStaged", "bodyOf", "new Windows", "inLine", "staged"]) expect(src.includes(gone) ? gone : "").toBe("");
    const others = await Promise.all(["main.ts", "runner.ts", "vault.ts"].map((f) => Bun.file(new URL(`../../src/enclave/${f}`, import.meta.url)).text()));
    for (const s of others) expect(s.includes(".admit(")).toBe(false);
  });
});
