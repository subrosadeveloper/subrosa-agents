// R10: the holder verify CLI. Right secret and key: "proof ok" and the statement; wrong key: "cannot open"; edited
// bundle: "dataHash mismatch"; an epoch not on chain: "no root". Runs the shipped entry (`bun run verify-statement`).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { MemoryStore } from "../../src/statements/store";
import { statementsApi } from "../../src/statements/http";
import { chainSetup, D, freePort, makeJob, TEST_HOME } from "./helpers";

const APP = join(import.meta.dir, "../..");
const BUN = process.execPath;
let s: Awaited<ReturnType<typeof chainSetup>>, dir: string, store: MemoryStore;

beforeAll(async () => {
  s = await chainSetup(3);
  store = new MemoryStore();
  const { job } = makeJob({ bookId: s.bookId, board: s.board, reporter: s.reporter, store, holders: async () => s.holders.map((h) => h.holder) });
  expect((await job.runJob(D("2026-11-03") + 900_000)).posted).toEqual([1]);
  dir = join(TEST_HOME, `cli-${process.pid}-${randomBytes(4).toString("hex")}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "bundle.json"), (await store.get(s.bookId, 1))!.json);
  s.holders.forEach((h, i) => {
    writeFileSync(join(dir, `secret-${i}`), h.holder.secret, { mode: 0o600 });
    writeFileSync(join(dir, `key-${i}`), h.privateKey, { mode: 0o600 });
    writeFileSync(join(dir, `root-${i}`), h.root, { mode: 0o600 });
  });
}, 60_000);
afterAll(async () => { await s?.a.stop(); if (dir) rmSync(dir, { recursive: true, force: true }); });

async function run(args: string[]) {
  const p = Bun.spawn([BUN, "run", "verify-statement", ...args], { cwd: APP, stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" } });
  const [out, err, code] = [await new Response(p.stdout).text(), await new Response(p.stderr).text(), await p.exited];
  return { out, err, code };
}
const base = (i: number, extra: string[] = []) => ["--epoch", "1", "--secret-file", join(dir, `secret-${i}`), "--key-file", join(dir, `key-${i}`), "--rpc", s.a.rpc, "--board", s.boardAddr, "--bundle", join(dir, "bundle.json"), ...extra];

describe("R10 verify CLI", () => {
  test("every holder: root on chain, leaf found, proof ok, dataHash ok, then its own statement", async () => {
    for (let i = 0; i < 3; i++) {
      const r = await run(base(i));
      expect(r.code).toBe(0);
      const lines = r.out.split("\n");
      expect(lines[0]).toMatch(/^root on chain: 0x[0-9a-f]{64} \(leaves 3/);
      expect(lines[1]).toMatch(/^leaf found/);
      expect(lines[2]).toBe("proof ok (ReceiptBoard.verify on chain: true)");
      expect(lines[3]).toBe("dataHash ok");
      expect(JSON.parse(lines.slice(4).join("\n"))).toMatchObject({ v: 1, epoch: 1, day: "2026-11-02", account: `account ${i}` });
      expect(r.out).not.toContain(s.holders[i].holder.secret);
    }
  });

  test("wrong key: cannot open", async () => {
    const r = await run(["--epoch", "1", "--secret-file", join(dir, "secret-0"), "--key-file", join(dir, "key-1"), "--rpc", s.a.rpc, "--board", s.boardAddr, "--bundle", join(dir, "bundle.json")]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("proof ok");
    expect(r.out).toContain("cannot open");
  });

  test("edited bundle: dataHash mismatch (another holder's item edited, and the holder's own)", async () => {
    const b = JSON.parse((await store.get(s.bookId, 1))!.json);
    const mineTag = (await import("../../../sdk/src/receipts")).accountTag(s.holders[0].holder.secret);
    const other = b.items.findIndex((x: { tag: string }) => x.tag !== mineTag);
    const e1 = structuredClone(b); e1.items[other].sealed.ct = Buffer.from("tampered").toString("base64");
    writeFileSync(join(dir, "edited1.json"), JSON.stringify(e1));
    let r = await run(base(0).slice(0, -1).concat(join(dir, "edited1.json")));
    expect(r.code).toBe(1); expect(r.out).toContain("proof ok"); expect(r.out).toContain("dataHash mismatch");
    const mine = b.items.findIndex((x: { tag: string }) => x.tag === mineTag);
    const e2 = structuredClone(b); e2.items[mine].sealed.iv = Buffer.from(randomBytes(12)).toString("base64");
    writeFileSync(join(dir, "edited2.json"), JSON.stringify(e2));
    r = await run(base(0).slice(0, -1).concat(join(dir, "edited2.json")));
    expect(r.code).toBe(1); expect(r.out).toContain("proof failed"); expect(r.out).toContain("dataHash mismatch");
    expect(r.out).not.toContain("account 0");
  });

  test("an epoch not on chain: no root", async () => {
    const r = await run(base(0).map((x) => (x === "1" ? "2" : x)));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^no root: epoch 2 is not on chain/);
  });

  test("from the wallet root alone (--root-file), with the bundle fetched from the public API", async () => {
    const port = await freePort();
    const srv = Bun.serve({ port, hostname: "127.0.0.1", fetch: statementsApi({ store, bookId: s.bookId, accessLog: () => {} }).fetch });
    try {
      const r = await run(["--epoch", "1", "--root-file", join(dir, "root-2"), "--index", "0", "--rpc", s.a.rpc, "--board", s.boardAddr, "--bundle", `http://127.0.0.1:${port}/v1/epochs/1/bundle`]);
      expect(r.code).toBe(0);
      expect(r.out).toContain("proof ok"); expect(r.out).toContain('"account": "account 2"');
    } finally { srv.stop(true); }
  });

  test("usage errors exit 64", async () => {
    expect((await run(["--epoch", "x"])).code).toBe(64);
  });
});
