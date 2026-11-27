// seats.ts: the seat record and its byte cap, the per-master write-behind, capacity and its alert lines, the reaper
// (cursor, 256 a run, re-check on the live object, the D38 rule), derived agent keys, tickets, the refusal of the old
// sealed layout, and the runner's per-master records. Fixed clock and fixed sealer root: the same answer on any day.
import { describe, expect, test } from "bun:test";
import { BOOK_RECORD_MAX_BYTES, RecordTooLarge, RUNNER_RECORD_MAX_BYTES, SEAT_RECORD_MAX_BYTES } from "../../src/enclave/records";
import { MemorySealer, utf8, type Sealer } from "../../src/enclave/sealer";
import { Bucket, N_MAX_DEFAULT, OldLayoutError, REAP_MAX_PER_RUN, SEAT_REAP_GRACE_MS, SeatStore, TICKET_MAX_CHARS, TICKET_TTL_MS } from "../../src/enclave/seats";
import { KeyVault } from "../../src/enclave/vault";
import { CountingSealer } from "./admission-model";
import { addMaster, DAY, makeEnv, MIN, seat, TEST_T0, venueOf } from "./helpers";

const ROOT = new Uint8Array(32).fill(9);
const T0 = TEST_T0;
const addr = (i: number): string => `0x${(i + 1).toString(16).padStart(40, "0")}`;
const KEY = Buffer.alloc(32, 5);
const put = (st: SeatStore, m: string, t: number, validDays = 30) => st.admit(m, "hl-tradexyz", { t, id: st.agentId(m, "hl-tradexyz", t), validUntilMs: t + validDays * DAY }, KEY, t);

describe("derived agent keys and tickets", () => {
  test("an agent key is a function of (root, master, venue, t): the same across restarts, different for any other input, never sealed", async () => {
    const sealer = new CountingSealer(ROOT);
    const a = await SeatStore.open(sealer), b = await SeatStore.open(sealer), other = await SeatStore.open(new MemorySealer(new Uint8Array(32).fill(8)));
    const id = a.agentId(addr(1), "hl-tradexyz", T0);
    expect(id).toMatch(/^0x[0-9a-f]{40}$/);
    expect(b.agentId(addr(1), "hl-tradexyz", T0)).toBe(id);
    const others = [a.agentId(addr(2), "hl-tradexyz", T0), a.agentId(addr(1), "hl-core", T0), a.agentId(addr(1), "hl-tradexyz", T0 + 1), other.agentId(addr(1), "hl-tradexyz", T0)];
    expect(new Set([id, ...others]).size).toBe(5);
    expect(a.agentId(addr(1), "hl-kinetiq", T0)).toMatch(/^0x[0-9a-f]{40}$/); // every W1 venue is a Hyperliquid agent address
    expect(sealer.writes).toBe(0); // deriving stores nothing
    // the signer the runner gets is the key the seat's id names
    const env = await makeEnv({ sealer: new MemorySealer(ROOT) });
    await seat(env, addr(1), T0);
    const s = await env.vault.signer(addr(1), "hl-tradexyz", T0 + 1);
    expect((s as { address: string }).address.toLowerCase()).toBe(env.vault.record(addr(1), "hl-tradexyz")!.address!);
    expect(JSON.stringify(s)).not.toContain(Buffer.from(env.vault.seats.agentKey(addr(1), "hl-tradexyz", T0)).toString("hex"));
  });

  test("a ticket is at most 512 characters, checks with its HMAC alone, and any change to it is refused", async () => {
    const st = await SeatStore.open(new MemorySealer(ROOT)), other = await SeatStore.open(new MemorySealer(new Uint8Array(32).fill(8)));
    const tk = st.issueTicket({ master: addr(1), venue: "hl-kinetiq", t: T0, accountIndex: 9 });
    expect(tk.length).toBeLessThanOrEqual(TICKET_MAX_CHARS);
    expect(tk).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(st.readTicket(tk)).toBeNull(); // no W1 venue takes an account index: a ticket naming one is refused
    expect(st.readTicket(st.issueTicket({ master: addr(1), venue: "hl-tradexyz", t: T0 }))).toEqual({ master: addr(1), venue: "hl-tradexyz", t: T0 });
    expect(other.readTicket(tk)).toBeNull(); // another enclave's ticket
    const [body, mac] = tk.split(".") as [string, string];
    const forged = Buffer.from(JSON.stringify([1, addr(2), "hl-kinetiq", T0, 9])).toString("base64url");
    for (const bad of [`${forged}.${mac}`, `${body}.${mac.slice(0, -1)}A`, `${body}`, `${body}.${mac}.x`, "", "x".repeat(600), `${body}.${"A".repeat(43)}`]) expect(st.readTicket(bad)).toBeNull();
  });
});

describe("the seat record", () => {
  test("the replay ring is a fixed 768 bytes: a pair is accepted once, the 65th pushes the oldest out and raises the floor to its ts", async () => {
    const st = await SeatStore.open(new MemorySealer(ROOT), { nowMs: T0 });
    const s = st.admit("0x" + "00".repeat(19) + "0a", "hl-tradexyz", { t: T0, id: "0x" + "12".repeat(20), validUntilMs: T0 + 30 * DAY }, Buffer.alloc(32, 1), T0);
    expect(T0).toBeGreaterThan(2 ** 32); // both halves of the ts are in play
    expect(s.once(T0 + 1, 7)).toBe(true);
    expect(s.once(T0 + 1, 7)).toBe(false); // the same pair: a replay
    expect(s.once(T0 + 1, 8)).toBe(true); // the same ts, another request
    expect(s.once(T0 + 1 + 2 ** 32, 7)).toBe(true); // the same low word, another ts
    expect([s.ringN, s.floor]).toEqual([3, 0]);
    for (let k = 0; k < 61; k++) expect(s.once(T0 + 10 + k, k)).toBe(true);
    expect([s.ringN, s.floor]).toEqual([64, 0]);
    expect(s.once(T0 + 100, 1)).toBe(true); // the oldest (T0 + 1, 7) leaves
    expect([s.ringN, s.floor]).toEqual([64, T0 + 1]);
    expect(s.once(T0 + 101, 1)).toBe(true); // (T0 + 1, 8) leaves: the floor does not move back
    expect(s.once(T0 + 102, 1)).toBe(true); // (T0 + 1 + 2^32, 7) leaves: the floor is the largest ts ever dropped
    expect(s.floor).toBe(T0 + 1 + 2 ** 32);
    expect(s.once(T0 + 100, 1)).toBe(false); // still in the ring
    for (let k = 0; k < 500; k++) s.once(T0 + 1_000 + k, k);
    expect(s.ringN).toBe(64);
  });
  test("a seat with all three venues seals well under its 1,024-byte cap, and survives a restart exactly", async () => {
    const sealer = new CountingSealer(ROOT);
    const st = await SeatStore.open(sealer, { nowMs: T0 });
    const m = addr(1);
    st.admit(m, "hl-tradexyz", { t: T0, id: st.agentId(m, "hl-tradexyz", T0), validUntilMs: T0 + 30 * DAY }, KEY, T0);
    st.admit(m, "hl-core", { t: T0 + 1, id: st.agentId(m, "hl-core", T0 + 1), validUntilMs: T0 + 30 * DAY }, KEY, T0 + 1);
    st.admit(m, "hl-kinetiq", { t: T0 + 2, id: st.agentId(m, "hl-kinetiq", T0 + 2), validUntilMs: T0 + 30 * DAY }, KEY, T0 + 2);
    await st.save(m);
    expect(sealer.blobCount).toBe(1);
    expect(sealer.largestEver).toBeLessThanOrEqual(SEAT_RECORD_MAX_BYTES);
    expect(sealer.largestEver).toBeLessThan(700);
    const again = await SeatStore.open(sealer, { nowMs: T0 + 5 });
    expect(again.size).toBe(1);
    expect(again.get(m)!.venues).toEqual(st.get(m)!.venues);
    expect(again.get(m)!.reqKey.equals(KEY)).toBe(true);
    expect(again.get(m)!.nonce).toBe(st.get(m)!.nonce);
  });

  test("an agent only moves forward in time, and a field the schema would refuse cannot be written", async () => {
    const st = await SeatStore.open(new MemorySealer(ROOT), { nowMs: T0 });
    put(st, addr(1), T0);
    expect(() => put(st, addr(1), T0)).toThrow(/forward/);
    expect(() => put(st, addr(1), T0 - 1)).toThrow(/forward/);
    put(st, addr(1), T0 + 1);
    expect(() => st.admit(addr(2), "hl-kinetiq", { t: T0, id: "ab".repeat(32), validUntilMs: T0 + DAY, accountIndex: 255 }, KEY, T0)).toThrow();
    expect(() => st.admit(addr(2), "hl-tradexyz", { t: T0, id: "x".repeat(9_000), validUntilMs: T0 + DAY }, KEY, T0)).toThrow();
    expect(() => st.admit(addr(2), "hl-tradexyz", { t: T0, id: addr(9), validUntilMs: T0 + DAY, accountIndex: 1 }, KEY, T0)).toThrow();
    expect(st.has(addr(2))).toBe(false);
  });

  test("open() refuses the old sealed layout and names what it found; nothing is migrated", async () => {
    for (const name of ["vault/m/0xabc", "vault/used/0", "vault/index", "key/0xabc/hl-tradexyz/1", "reqkeys/index", "masters/index"]) {
      const sealer = new MemorySealer(ROOT);
      await sealer.seal(name, utf8("{}"));
      const e = await SeatStore.open(sealer).then(() => null, (x) => x);
      expect(e).toBeInstanceOf(OldLayoutError);
      expect((e as Error).message).toContain(name.startsWith("vault/") ? "vault/" : name.startsWith("key/") ? "key/" : name);
      expect((e as Error).message).toContain("no migration");
      await expect(KeyVault.open(sealer)).rejects.toBeInstanceOf(OldLayoutError);
      expect(await sealer.has(name)).toBe(true); // refused, not removed
    }
    await SeatStore.open(new MemorySealer(ROOT)); // an empty directory starts
  });
});

describe("the per-master write-behind", () => {
  /** A sealer whose writes wait until released, and that can fail the next one. */
  class SlowSealer extends CountingSealer {
    gate: (() => void)[] = [];
    hold = false;
    async seal(name: string, bytes: Uint8Array): Promise<void> {
      if (this.hold) await new Promise<void>((r) => this.gate.push(r));
      return super.seal(name, bytes);
    }
    release(): void { for (const g of this.gate.splice(0)) g(); }
  }
  test("changes made while a write is in flight are written once more, latest state; each caller's promise covers its own change", async () => {
    const sealer = new SlowSealer(ROOT);
    const st = await SeatStore.open(sealer, { nowMs: T0 });
    const m = addr(1);
    put(st, m, T0);
    sealer.hold = true;
    const p1 = st.save(m);
    await new Promise((r) => setImmediate(r));
    expect(sealer.gate.length).toBe(1); // the first write is waiting on the disk
    put(st, m, T0 + 1); const p2 = st.save(m);
    put(st, m, T0 + 2); const p3 = st.save(m);
    let done2 = false; void p2.then(() => { done2 = true; });
    sealer.release();
    await new Promise((r) => setImmediate(r));
    expect(done2).toBe(false); // the first write did not carry p2's change
    sealer.release();
    await Promise.all([p1, p2, p3]);
    expect(sealer.writes).toBe(2); // not three: the write-behind wrote the latest state once
    sealer.hold = false;
    expect((await SeatStore.open(sealer)).get(m)!.venues["hl-tradexyz"]!.t).toBe(T0 + 2);
  });
  test("a failed seal rejects the caller, and the next save writes the state that was missed", async () => {
    const sealer = new CountingSealer(ROOT);
    const st = await SeatStore.open(sealer, { nowMs: T0 });
    put(st, addr(1), T0);
    sealer.failNext = true;
    await expect(st.save(addr(1))).rejects.toThrow();
    expect(sealer.blobCount).toBe(0);
    await st.reap(() => T0 + 1); // the reaper's run retries what a failed write left
    await new Promise((r) => setImmediate(r));
    expect(sealer.blobCount).toBe(1);
  });
  const BUSY = ["NVDA", "TSLA", "AAPL", "MSFT", "AMZN", "META", "GOOGL"];
  test("what an owner changes is one small record: the core (mandate, brake) is sealed apart from the trading book, at most 4,096 bytes however much the master trades", async () => {
    const sealer = new CountingSealer(ROOT);
    const env = await makeEnv({ sealer, persist: true, equity: 60_000 });
    const ms: string[] = [];
    for (let i = 0; i < 12; i++) ms.push(await addMaster(env, T0, i % 2 ? "protect" : "quiet-dip",
      i % 2 ? { dropPct: 3, coverRatio: 1, stocks: BUSY } : { watchlist: BUSY, dipPct: 2, weeklyLimitUsd: 50_000, venue: "hl-tradexyz" }, "hl-tradexyz", addr(i) as `0x${string}`));
    expect((await sealer.list("runner/")).length).toBe(12);
    expect((await sealer.list("book/")).length).toBe(0); // a request never writes the book
    expect(await sealer.has("masters/index")).toBe(false);
    let core = 0, book = 0;
    const seal = sealer.seal.bind(sealer);
    sealer.seal = async (n: string, b: Uint8Array) => { if (n.startsWith("runner/")) core = Math.max(core, b.byteLength + 28); if (n.startsWith("book/")) book = Math.max(book, b.byteLength + 28); return seal(n, b); };
    let x = 7;
    const rnd = () => ((x = (x * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);
    for (let t = 1; t <= 400; t++) {
      const prices: Record<string, number> = {}, highs: Record<string, number> = {}, exp: Record<string, number> = {};
      for (const s of BUSY) { highs[s] = 100; prices[s] = 80 + rnd() * 25; exp[s] = 20_000; }
      env.feeds.snap = { prices, highs20d: highs, stockExposureUsd: exp };
      await env.runner.tick(T0 + t * MIN);
    }
    expect(env.logLines.filter((l) => l.includes("not_saved"))).toEqual([]);
    expect(core).toBeGreaterThan(0);
    expect(core).toBeLessThanOrEqual(RUNNER_RECORD_MAX_BYTES);
    expect(core).toBeLessThan(2_048); // the core does not grow with trading
    expect(book).toBeGreaterThan(core); // the busy part is the book
    expect(book).toBeLessThanOrEqual(BOOK_RECORD_MAX_BYTES);
    // the brake of one busy master: one write, the core, whatever the number of masters and the size of its book
    const w = sealer.writes; sealer.largestWrite = 0;
    await env.runner.setUserBrake(ms[7]!, true);
    expect(sealer.writes - w).toBe(1);
    expect(sealer.largestWrite).toBeLessThanOrEqual(RUNNER_RECORD_MAX_BYTES);
    // a new mandate too, although it resets the rule state
    const w1 = sealer.writes;
    await env.runner.setMandate(ms[6]!, env.runner.master(ms[8]!)!.mandate!);
    expect(sealer.writes - w1).toBe(1);
    // a restart gives every master back, and the master whose mandate changed comes back with no rule state of the old one
    const env2 = await makeEnv({ sealer, persist: true });
    expect(env2.runner.master(ms[7]!)!.userBrake).toBe(true);
    expect(env2.runner.master(ms[8]!)!.userBrake).toBe(false);
    expect(env2.runner.master(ms[6]!)!.ruleState).toEqual({});
    expect(env2.runner.master(ms[6]!)!.mandate!.hash).toBe(env.runner.master(ms[8]!)!.mandate!.hash);
    const a = env.runner.master(ms[8]!)!, b = env2.runner.master(ms[8]!)!;
    expect(JSON.parse(JSON.stringify({ ...b, ruleSeq: b.ruleSeq ?? 0 }))).toEqual(JSON.parse(JSON.stringify({ ...a, ruleSeq: a.ruleSeq ?? 0 })));
    console.log(`measured: largest core record ${core} bytes, largest book record ${book} bytes (12 masters, 7 symbols, 400 ticks)`);
  }, 120_000);
  test("a core record over its cap is refused by the writer, never sealed; a reaped master's two records are removed", async () => {
    const sealer = new CountingSealer(ROOT);
    const env = await makeEnv({ sealer, persist: true });
    await seat(env, addr(1), T0);
    await env.runner.save(addr(1), true);
    expect([await sealer.has(`runner/${addr(1)}`), await sealer.has(`book/${addr(1)}`)]).toEqual([true, true]);
    const before = sealer.totalBytes;
    (env.runner.master(addr(1)) as unknown as { mustClose: unknown[] }).mustClose = Array.from({ length: 200 }, (_, i) => ({ venue: "hl-tradexyz", market: `xyz:JUNK${i}` }));
    await expect(env.runner.save(addr(1))).rejects.toBeInstanceOf(RecordTooLarge);
    expect(sealer.totalBytes).toBe(before);
    env.runner.drop(addr(1));
    await new Promise((r) => setImmediate(r));
    expect([await sealer.has(`runner/${addr(1)}`), await sealer.has(`book/${addr(1)}`)]).toEqual([false, false]);
  });
});

describe("capacity", () => {
  test("N_MAX is 10,000 by default and an operator setting; a full enclave refuses a reservation and says so once a minute", async () => {
    expect(N_MAX_DEFAULT).toBe(10_000);
    expect((await SeatStore.open(new MemorySealer(ROOT))).nMax).toBe(10_000);
    const lines: string[] = [];
    const st = await SeatStore.open(new MemorySealer(ROOT), { nowMs: T0, nMax: 10, logLine: (s) => lines.push(s) });
    for (let i = 0; i < 7; i++) put(st, addr(i), T0);
    expect(lines).toEqual([]);
    put(st, addr(7), T0);
    expect(lines).toEqual(["ALERT seats_80_percent: seats 8/10"]); // once, at the crossing
    put(st, addr(8), T0);
    expect(st.reserve(T0)).toBe(true); // the tenth place is held while the venue is asked
    expect(st.reserve(T0)).toBe(false); // and nobody else gets it meanwhile
    st.admit(addr(9), "hl-tradexyz", { t: T0, id: st.agentId(addr(9), "hl-tradexyz", T0), validUntilMs: T0 + DAY }, KEY, T0, true);
    expect(st.size).toBe(10);
    for (let i = 0; i < 50; i++) expect(st.reserve(T0 + 1_000 + i)).toBe(false);
    expect(lines.filter((l) => l.startsWith("ALERT seats_at_capacity")).length).toBe(1); // 51 refusals, one line
    expect(st.reserve(T0 + 61_000)).toBe(false);
    expect(lines.filter((l) => l.startsWith("ALERT seats_at_capacity")).length).toBe(2);
    expect(lines.at(-1)).toContain("seats 10/10");
    expect(lines.join("\n")).not.toContain("0x"); // never a master
    // an existing owner is untouched by a full enclave: its renewal needs no reservation
    put(st, addr(0), T0 + 5);
    // a released reservation is a free place again
    const st2 = await SeatStore.open(new MemorySealer(ROOT), { nowMs: T0, nMax: 1, logLine: () => {} });
    expect(st2.reserve(T0)).toBe(true); st2.release();
    expect(st2.reserve(T0)).toBe(true);
  });
});

describe("the reaper", () => {
  test("a seat goes 7 days after its last agent expired, never earlier, and its sealed record goes with it", async () => {
    const sealer = new CountingSealer(ROOT);
    const st = await SeatStore.open(sealer, { nowMs: T0 });
    put(st, addr(1), T0, 30); put(st, addr(2), T0, 30);
    put(st, addr(2), T0 + 20 * DAY, 30); // renewed: its last agent expires 20 days later
    await Promise.all([st.save(addr(1)), st.save(addr(2))]);
    const gone: string[] = [];
    const run = async (t: number) => { const r = await st.reap(() => t, { onRemoved: (m) => gone.push(m) }); await new Promise((x) => setImmediate(x)); return r; };
    expect((await run(T0 + 37 * DAY - 1)).removed).toBe(0);
    expect((await run(T0 + 37 * DAY)).removed).toBe(1);
    expect(gone).toEqual([addr(1)]);
    expect(st.has(addr(1))).toBe(false);
    expect(await sealer.has(`seat/${addr(1)}`)).toBe(false);
    expect(await sealer.has(`seat/${addr(2)}`)).toBe(true);
    expect((await run(T0 + 57 * DAY)).removed).toBe(1);
    expect(sealer.blobCount).toBe(0);
    void SEAT_REAP_GRACE_MS;
  });

  test("a run visits at most 256 seats from a saved cursor and yields between batches; the next run goes on from there", async () => {
    const st = await SeatStore.open(new MemorySealer(ROOT), { nowMs: T0, logLine: () => {} });
    for (let i = 0; i < 600; i++) put(st, addr(i), T0, 1);
    let pauses = 0;
    const o = { pause: async () => { pauses++; } };
    const late = T0 + 9 * DAY;
    const r1 = await st.reap(() => late, o);
    expect(r1).toEqual({ visited: REAP_MAX_PER_RUN, removed: 256, wrapped: false });
    expect(pauses).toBeGreaterThanOrEqual(7); // 256 in batches of 32, the event loop given back between them
    expect(st.size).toBe(344);
    const r2 = await st.reap(() => late, o);
    expect(r2.removed).toBe(256);
    const r3 = await st.reap(() => late, o);
    expect(r3).toEqual({ visited: 88, removed: 88, wrapped: true });
    expect(st.size).toBe(0);
  });

  test("D38: only while the enclave is full, a seat whose venue accounts are dead is freed; one with anything at stake never is", async () => {
    const lines: string[] = [];
    const st = await SeatStore.open(new MemorySealer(ROOT), { nowMs: T0, nMax: 4, logLine: (s) => lines.push(s) });
    for (let i = 0; i < 3; i++) put(st, addr(i), T0);
    const asked: string[] = [];
    const dead = async (m: string) => { asked.push(m); return m === addr(1) || m === addr(2); };
    const t = T0 + DAY;
    expect((await st.reap(() => t, { dead })).removed).toBe(0);
    expect(asked).toEqual([]); // not full: the venue is not even asked
    put(st, addr(3), T0);
    expect(st.reserve(t)).toBe(false); // full: a newcomer is waiting
    const r = await st.reap(() => t, { dead });
    expect(r.removed).toBe(1); // one place was needed and one was freed: after it the enclave is no longer full
    expect(st.has(addr(1))).toBe(false);
    expect(st.has(addr(2))).toBe(true);
    expect(st.has(addr(0))).toBe(true);
    expect(st.reserve(t)).toBe(true);
  });

  test("D38 never frees a seat within the ticket lifetime of its newest agent, a seat that renewed while the venue was read, or on a failed read", async () => {
    const st = await SeatStore.open(new MemorySealer(ROOT), { nowMs: T0, nMax: 2, logLine: () => {} });
    put(st, addr(0), T0); put(st, addr(1), T0);
    // inside TICKET_TTL of its newest t: an activation's replay could otherwise make the same agent again
    expect((await st.reap(() => T0 + TICKET_TTL_MS, { dead: async () => true })).removed).toBe(0);
    // the venue read fails: unknown is never dead
    expect((await st.reap(() => T0 + DAY, { dead: async () => { throw new Error("read failed"); } })).removed).toBe(0);
    // the seat renews while its venue read is in flight: the condition is re-checked on the live object
    const t = T0 + DAY;
    const r = await st.reap(() => t, { dead: async (m) => { if (m === addr(0)) put(st, addr(0), t); return true; } });
    expect(st.has(addr(0))).toBe(true);
    expect(r.removed).toBe(1); // the other one, whose state did not change
    // a renewal in flight (its venue call) holds the seat
    const st2 = await SeatStore.open(new MemorySealer(ROOT), { nowMs: T0, nMax: 1, logLine: () => {} });
    put(st2, addr(0), T0).busy = true;
    expect((await st2.reap(() => T0 + 60 * DAY, { dead: async () => true })).removed).toBe(0);
  });

  test("the runner's venue read decides D38: under $10 with no position and nothing in flight is dead; a position, a balance or a failed read is not", async () => {
    const env = await makeEnv({ equity: 5 });
    const m = await addMaster(env, T0, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 5000, venue: "hl-tradexyz" });
    expect(await env.runner.venueDead(m, T0 + MIN)).toBe(true);
    const v = venueOf(env, m);
    v.equity = 10;
    expect(await env.runner.venueDead(m, T0 + MIN)).toBe(false); // $10 is the price of the seat
    v.equity = 0; v.pos.set("xyz:NVDA", 50);
    expect(await env.runner.venueDead(m, T0 + MIN)).toBe(false); // a position: something to brake
    v.pos.clear(); v.readFails = true;
    expect(await env.runner.venueDead(m, T0 + MIN)).toBe(false); // unknown
    v.readFails = false;
    expect(await env.runner.venueDead(m, T0 + MIN)).toBe(true);
    expect(await env.runner.venueDead("0x00000000000000000000000000000000000000ff", T0)).toBe(false);
  });
});

describe("the bucket", () => {
  test("refills by the clock up to its cap, never above; a clock step back restarts the refill and gives nothing back", () => {
    const b = new Bucket(20, 20 / 60_000, T0);
    for (let i = 0; i < 20; i++) expect(b.take(1, T0)).toBe(true);
    expect(b.take(1, T0)).toBe(false);
    expect(b.waitMs(1, T0)).toBe(3_000);
    expect(b.take(1, T0 + 3_000)).toBe(true);
    expect(b.take(1, T0 - 120_000)).toBe(false); // the clock stepped back
    expect(b.take(1, T0 - 120_000 + 3_000)).toBe(true);
    expect(b.units(T0 + DAY)).toBe(20);
  });
});
