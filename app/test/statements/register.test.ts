// Launch item A (2026-12-01): POST /v1/holders registers a master's account tag and statement public key with the
// reporter, signed by the master (the enclave's newcomer scheme). Before this route, HolderRegistry.register was
// called only by tests, so both books sealed nobody. Covers: register, replay refused, bad signature refused, no
// secret or key field accepted, an unseated master refused, the daily epoch then seals that holder, and the weekly
// book keeps a Plus holder and leaves a Solo holder out.
import { describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";
import { toHex } from "viem";
import { deriveMaster, newcomerSignMessage, receiptSecret, rootFromSignature } from "../../../sdk/src/derive";
import { accountTag, open } from "../../../sdk/src/receipts";
import { statementKeyPair } from "../../../sdk/src/statementkey";
import { MemorySealer } from "../../src/enclave/sealer";
import { ReplayLog } from "../../src/enclave/replay";
import { HolderRegistry } from "../../src/statements/holders";
import { statementsApi } from "../../src/statements/http";
import { HOLDERS_PATH, type RegisterDeps } from "../../src/statements/register";
import { MemoryStore } from "../../src/statements/store";
import { holderAdmit } from "../../src/statements/main";
import { fileTagBook, fileTagReader } from "../../src/enclave/subtags";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hex, StatementV1 } from "../../src/statements/types";
import { WeeklyAttestationJob } from "../../src/statements/weekly";
import { D, makeJob } from "./helpers";

const BOOK = `0x${"11".repeat(32)}` as Hex;
const T0 = D("2026-11-03") + 3_600_000;

/** A user's master 0 from a throwaway root (in memory only, never printed). */
function user() {
  const root = rootFromSignature(toHex(randomBytes(65)));
  const m = deriveMaster(root, 0);
  const keys = statementKeyPair(root, 0);
  return { account: privateKeyToAccount(m.privateKey as Hex), tag: accountTag(receiptSecret(root, 0)), keys };
}
type User = ReturnType<typeof user>;

function service(over: Partial<RegisterDeps> = {}) {
  let now = T0;
  const registry = new HolderRegistry(new MemorySealer());
  const seated = new Set<string>();
  const app = statementsApi({ store: new MemoryStore(), bookId: BOOK, accessLog: () => {},
    register: { registry, admit: async (m) => seated.has(m.toLowerCase()), now: () => now, ...over } });
  return { app, registry, seated, setNow: (t: number) => { now = t; }, now: () => now };
}

const body = (u: User, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ master: u.account.address, tag: u.tag, statementPublicKey: u.keys.publicKey, label: "main", venues: ["hl-tradexyz"], ...extra });

async function post(app: ReturnType<typeof statementsApi>, u: User, raw: string, ts: number, signer = u.account) {
  const h = `0x${createHash("sha256").update(raw, "utf8").digest("hex")}` as Hex;
  const sig = await signer.signMessage({ message: newcomerSignMessage("POST", HOLDERS_PATH, h, ts) });
  return app.fetch(new Request(`http://s${HOLDERS_PATH}`, { method: "POST", body: raw, headers: { "content-type": "application/json", "x-subrosa-ts": String(ts), "x-subrosa-sig": sig } }));
}

describe("POST /v1/holders", () => {
  test("a seated master registers its tag and statement key; nothing else is stored", async () => {
    const s = service(), u = user();
    s.seated.add(u.account.address.toLowerCase());
    const r = await post(s.app, u, body(u), s.now());
    expect(r.status).toBe(200);
    const h = (await s.registry.list())[0];
    expect(h).toEqual({ masterId: u.account.address, label: "main", tag: u.tag, statementPublicKey: u.keys.publicKey, venues: ["hl-tradexyz"], at: s.now() });
    expect(h.secret).toBeUndefined();
  });

  test("replay refused: the same signed request again, and an older one after a newer one, even after a restart", async () => {
    const s = service(), u = user();
    s.seated.add(u.account.address.toLowerCase());
    const raw = body(u), ts = s.now();
    expect((await post(s.app, u, raw, ts)).status).toBe(200);
    const again = await post(s.app, u, raw, ts);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "replay" });
    expect((await post(s.app, u, body(u, { label: "new" }), ts + 5)).status).toBe(200);
    expect((await post(s.app, u, raw, ts + 1)).status).toBe(409);
    // a fresh process on the same sealed list (the floor is sealed with the record)
    const app2 = statementsApi({ store: new MemoryStore(), bookId: BOOK, accessLog: () => {},
      register: { registry: s.registry, admit: async () => true, now: () => ts } });
    expect((await post(app2, u, raw, ts + 1)).status).toBe(409);
    expect((await s.registry.list())[0].label).toBe("new");
  });

  test("bad signature refused: another key, an edited body, a stale or future timestamp", async () => {
    const s = service(), u = user(), other = user();
    s.seated.add(u.account.address.toLowerCase());
    expect((await post(s.app, u, body(u), s.now(), other.account)).status).toBe(401);
    const raw = body(u), ts = s.now();
    const h = `0x${createHash("sha256").update(raw, "utf8").digest("hex")}` as Hex;
    const sig = await u.account.signMessage({ message: newcomerSignMessage("POST", HOLDERS_PATH, h, ts) });
    const edited = raw.replace('"main"', '"evil"');
    const r = await s.app.fetch(new Request(`http://s${HOLDERS_PATH}`, { method: "POST", body: edited, headers: { "x-subrosa-ts": String(ts), "x-subrosa-sig": sig } }));
    expect(r.status).toBe(401);
    expect((await post(s.app, u, body(u), s.now() - 61_000)).status).toBe(401);
    expect((await post(s.app, u, body(u), s.now() + 61_000)).status).toBe(401);
    expect(await s.registry.list()).toEqual([]);
  });

  test("no keys or secrets accepted: a secret, a private key or any extra field is refused", async () => {
    const s = service(), u = user();
    s.seated.add(u.account.address.toLowerCase());
    for (const extra of [{ secret: `0x${"ab".repeat(32)}` }, { privateKey: u.keys.privateKey }, { root: `0x${"cd".repeat(32)}` }]) {
      expect((await post(s.app, u, body(u, extra), s.now())).status).toBe(400);
    }
    expect((await post(s.app, u, body(u, { venues: ["hl-unknown"] }), s.now())).status).toBe(400);
    expect((await post(s.app, u, body(u, { tag: `0x${"0".repeat(64)}` }), s.now())).status).toBe(400);
    expect(await s.registry.list()).toEqual([]);
  });

  test("an unseated master is refused; a master's own bucket and the global bucket limit writes", async () => {
    const s = service({ limits: { globalPerMin: 1000, perMasterPerHour: 2 } }), u = user();
    expect((await post(s.app, u, body(u), s.now())).status).toBe(403);
    s.seated.add(u.account.address.toLowerCase());
    expect((await post(s.app, u, body(u), s.now() + 1)).status).toBe(200);
    expect((await post(s.app, u, body(u), s.now() + 2)).status).toBe(200);
    expect((await post(s.app, u, body(u), s.now() + 3)).status).toBe(429);
    const g = service({ limits: { globalPerMin: 1, perMasterPerHour: 10 } }), a = user();
    g.seated.add(a.account.address.toLowerCase());
    expect((await post(g.app, a, body(a), g.now())).status).toBe(200);
    expect((await post(g.app, a, body(a), g.now() + 1)).status).toBe(429);
  });

  test("one leaf per tag: another master cannot take a registered tag", async () => {
    const s = service(), u = user(), v = user();
    for (const x of [u, v]) s.seated.add(x.account.address.toLowerCase());
    expect((await post(s.app, u, body(u), s.now())).status).toBe(200);
    expect((await post(s.app, v, JSON.stringify({ master: v.account.address, tag: u.tag, statementPublicKey: v.keys.publicKey, label: "x", venues: [] }), s.now())).status).toBe(400);
    expect((await s.registry.list()).length).toBe(1);
  });

  test("the daily epoch then seals that holder: its tag, readable with its key", async () => {
    const s = service(), u = user();
    s.seated.add(u.account.address.toLowerCase());
    const { job } = makeJob({ bookId: BOOK, board: null as never, reporter: null as never, holders: () => s.registry.list() });
    expect((await job.buildDay("2026-11-02", 1)).count).toBe(0); // before: the padding leaf only
    expect((await post(s.app, u, body(u), s.now())).status).toBe(200);
    const b = await job.buildDay("2026-11-02", 1);
    expect(b.count).toBe(1);
    expect(b.items[0].tag).toBe(u.tag);
    const st = open(b.items[0].sealed, u.keys.privateKey) as unknown as StatementV1;
    expect([st.epoch, st.account]).toEqual([1, "main"]);
  });

  test("weekly: one registration serves both books; a Plus holder is in, a Solo holder is left out", async () => {
    const s = service(), plus = user(), solo = user();
    for (const x of [plus, solo]) { s.seated.add(x.account.address.toLowerCase()); expect((await post(s.app, x, body(x), s.now())).status).toBe(200); }
    const isPlus = new Set([plus.account.address.toLowerCase()]);
    const w = new WeeklyAttestationJob({ bookId: `0x${"77".repeat(32)}`, board: null as never, reporter: null as never, store: new MemoryStore(),
      log: new ReplayLog(new MemorySealer(), null), holders: () => s.registry.list(), readers: {}, bookOpenedMs: D("2026-11-01") + 3_600_000,
      alert: () => {}, weeklyFor: async (m) => isPlus.has(m.toLowerCase()) });
    const b = await w.buildDay("2026-11-02", 1);
    expect(b.count).toBe(1);
    expect(b.items[0].tag).toBe(plus.tag);
    expect((open(b.items[0].sealed, plus.keys.privateKey) as unknown as StatementV1).kind).toBe("weekly");
    expect(b.items.some((i) => i.tag === solo.tag)).toBe(false);
  });

  test("not mounted without register deps: the read-only API has no write route", async () => {
    const app = statementsApi({ store: new MemoryStore(), bookId: BOOK, accessLog: () => {} });
    expect((await app.fetch(new Request(`http://s${HOLDERS_PATH}`, { method: "POST", body: "{}" }))).status).toBe(404);
  });
  test("admission with mainnet values: the tags volume admits a seated master only; no volume on mainnet admits nobody", async () => {
    const dir = mkdtempSync(join(tmpdir(), "holders-admit-"));
    try {
      const seated = user(), stranger = user();
      await fileTagBook(dir).put(seated.account.address, `0x${"ab".repeat(32)}`);
      const admit = holderAdmit("mainnet", fileTagReader(dir));
      expect(await admit(seated.account.address)).toBe(true);
      expect(await admit(stranger.account.address)).toBe(false);
      expect(await holderAdmit("mainnet")(stranger.account.address)).toBe(false);
      expect(await holderAdmit("testnet")(stranger.account.address)).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("an oversized body is refused before it is read", async () => {
    const s = service(), u = user();
    s.seated.add(u.account.address.toLowerCase());
    const raw = body(u, { label: "x".repeat(3000) });
    const r = await s.app.fetch(new Request(`http://s${HOLDERS_PATH}`, { method: "POST", body: raw, headers: { "content-length": String(raw.length), "x-subrosa-ts": String(s.now()), "x-subrosa-sig": `0x${"11".repeat(65)}` } }));
    expect(r.status).toBe(400);
  });
});
