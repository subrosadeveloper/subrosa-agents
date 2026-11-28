// R11: production entry. `bun run statements --once` against anvil with 06's 31337 deployment (deploy.sh, to a temp
// deployments dir) posts epoch 1 for a book opened in test setup; every holder then verifies its statement with the
// shipped CLI from nothing but its secrets, the public bundle and the RPC. An outsider learns only the root and count.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { toHex } from "viem";
import { open } from "../../../sdk/src/receipts";
import { ReplayLog } from "../../src/enclave/replay";
import { HolderRegistry } from "../../src/statements/holders";
import { Board } from "../../src/statements/chain";
import { DAY_MS, isoDay } from "../../src/statements/job";
import { devReporter, freePort, fund, makeHolder, openBook, REPO, startAnvil, startPostgres } from "./helpers";

const APP = join(REPO, "app"), BUN = process.execPath;
let a: Awaited<ReturnType<typeof startAnvil>>, pg: Awaited<ReturnType<typeof startPostgres>>, rep: Awaited<ReturnType<typeof devReporter>>;
let work: string, boardAddr: `0x${string}`, bookId: `0x${string}`, env: Record<string, string>;
const holders = [makeHolder(0, ["hl-tradexyz"]), makeHolder(1), makeHolder(2)];
const opened = isoDay(Date.now() - 2 * DAY_MS), day1 = isoDay(Date.now() - DAY_MS);

async function sh(cmd: string[], extra: Record<string, string> = {}, cwd = APP) {
  const p = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", LC_ALL: "C", ...extra } });
  const [out, err, code] = [await new Response(p.stdout).text(), await new Response(p.stderr).text(), await p.exited];
  return { out, err, code };
}

beforeAll(async () => {
  [a, pg, rep] = await Promise.all([startAnvil(), startPostgres(), devReporter()]);
  work = mkdtempSync(join(tmpdir(), "subrosa-e2e-"));
  const d = await sh(["/bin/bash", join(REPO, "scripts/deploy/deploy.sh"), "31337", a.rpc], { SUBROSA_DEPLOYMENTS_DIR: join(work, "deployments"), SUBROSA_OUT_DIR: join(work, "out") }, REPO);
  if (d.code !== 0) throw new Error(`deploy failed: ${d.out.slice(-300)}`);
  boardAddr = JSON.parse(readFileSync(join(work, "deployments/31337.json"), "utf8")).addresses.ReceiptBoard;
  // test setup: holders registered (as the web app does), one logged send on day 1, the book opened two days ago
  const reg = new HolderRegistry(rep.sealer);
  for (const h of holders) await reg.register(h.holder);
  const log = new ReplayLog(rep.sealer, rep.dir);
  await log.append({ nowMs: Date.parse(`${day1}T09:30:00Z`), masterId: holders[0].holder.masterId, kind: "send", inputs: null, decision: null, children: [],
    venueResults: [{ clientId: "0x01", ok: true, attempts: 1, usd: 125.5, reduceOnly: false, venue: "hl-tradexyz", market: "xyz:NVDA", side: "long", atMs: Date.parse(`${day1}T09:30:00Z`) }] });
  await fund(a, rep.reporter.address);
  bookId = await openBook(a, boardAddr, rep.reporter.address);
  env = { STATEMENTS_RPC_URL: a.rpc, STATEMENTS_CHAIN_ID: "31337", STATEMENTS_BOOK_ID: bookId, STATEMENTS_BOOK_OPENED: opened, STATEMENTS_DATA_DIR: rep.dir,
    STATEMENTS_SEALER: "dev", STATEMENTS_DATABASE_URL: pg.url, STATEMENTS_VENUE_READS: "off", STATEMENTS_DEPLOYMENTS_DIR: join(work, "deployments") };
  holders.forEach((h, i) => { writeFileSync(join(rep.dir, `h${i}.secret`), h.holder.secret, { mode: 0o600 }); writeFileSync(join(rep.dir, `h${i}.key`), h.privateKey, { mode: 0o600 }); });
}, 120_000);
afterAll(async () => { await a?.stop(); await pg?.stop(); rep?.cleanup(); if (work) rmSync(work, { recursive: true, force: true }); }, 60_000);

describe("R11 statements --once on anvil, verified by the holder CLI", () => {
  test("the deploy file's ReceiptBoard is the committed 31337 address (the CLI's default)", () => {
    expect(JSON.parse(readFileSync(join(REPO, "contracts/deployments/31337.json"), "utf8")).addresses.ReceiptBoard).toBe(boardAddr);
  });

  test("a reporter other than the book's: refuses to start", async () => {
    const other = await devReporter();
    try {
      const r = await sh([BUN, "run", "statements", "--once"], { ...env, STATEMENTS_DATA_DIR: other.dir });
      expect(r.code).toBe(1);
      expect(r.err).toContain("refusing to start: reporter does not match the book's reporter on chain");
    } finally { other.cleanup(); }
  });

  test("--once posts epoch 1; a second --once posts nothing", async () => {
    const r = await sh([BUN, "run", "statements", "--once"], env);
    expect(r.out).toContain("statements once: posted=1 skipped=-");
    expect(r.code).toBe(0);
    const board = new Board(boardAddr, a.client);
    expect(await board.root(bookId, 1)).toMatchObject({ leaves: 3 });
    expect((await board.book(bookId)).lastEpoch).toBe(1);
    const r2 = await sh([BUN, "run", "statements", "--once"], env);
    expect(r2.out).toContain("posted=- skipped=up to date");
  });

  test("service mode serves the bundle; every holder verifies on chain; an outsider learns only root and count", async () => {
    const port = await freePort();
    const p = Bun.spawn([BUN, "run", "statements"], { cwd: APP, stdout: "pipe", stderr: "pipe",
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", LC_ALL: "C", ...env, STATEMENTS_PORT: String(port) } });
    try {
      const api = `http://127.0.0.1:${port}`;
      for (let i = 0; ; i++) { try { const r = await fetch(`${api}/v1/epochs/latest`); if (r.ok && ((await r.json()) as { epoch: number | null }).epoch) break; } catch {} if (i > 100) throw new Error("service did not start"); await Bun.sleep(100); }
      const latest = await (await fetch(`${api}/v1/epochs/latest`)).json();
      const chain = await new Board(boardAddr, a.client).root(bookId, 1);
      expect(latest).toMatchObject({ epoch: 1, root: chain.root, dataHash: chain.dataHash, count: 3 });
      for (let i = 0; i < holders.length; i++) {
        const r = await sh([BUN, "run", "verify-statement", "--epoch", "1", "--secret-file", join(rep.dir, `h${i}.secret`), "--key-file", join(rep.dir, `h${i}.key`), "--rpc", a.rpc,
          "--bundle", `${api}/v1/epochs/1/bundle`]);
        expect(r.code).toBe(0);
        expect(r.out).toContain("proof ok (ReceiptBoard.verify on chain: true)");
        expect(r.out).toContain("dataHash ok");
        const st = JSON.parse(r.out.split("\n").slice(4).join("\n"));
        expect(st).toMatchObject({ v: 1, epoch: 1, day: day1, account: `account ${i}` });
        if (i === 0) expect(st.venues[0]).toMatchObject({ venue: "hl-tradexyz", navUsd: "unavailable", fills: [{ market: "xyz:NVDA", side: "buy", usd: "125.50", px: "unavailable" }] });
        console.log(`holder ${i}: proof ok on chain, statement opened`);
      }
      // outsider: the bundle has a root, a count and opaque items; no label, master, key or venue in clear
      const raw = await (await fetch(`${api}/v1/epochs/1/bundle`)).text();
      for (const h of holders) for (const x of [h.holder.label, h.holder.masterId, h.holder.statementPublicKey, h.holder.secret.slice(2)]) expect(raw).not.toContain(x);
      for (const x of ["hl-tradexyz", "NVDA", "125.5", "account"]) expect(raw).not.toContain(x);
      const b = JSON.parse(raw);
      expect(Object.keys(b).sort()).toEqual(["bookId", "count", "dataHash", "day", "epoch", "items", "root"]);
      const stranger = makeHolder(9);
      for (const it of b.items) expect(() => open(it.sealed, stranger.privateKey)).toThrow();
      writeFileSync(join(rep.dir, "s.secret"), toHex(randomBytes(32)), { mode: 0o600 }); writeFileSync(join(rep.dir, "s.key"), stranger.privateKey, { mode: 0o600 });
      const o = await sh([BUN, "run", "verify-statement", "--epoch", "1", "--secret-file", join(rep.dir, "s.secret"), "--key-file", join(rep.dir, "s.key"), "--rpc", a.rpc, "--bundle", `${api}/v1/epochs/1/bundle`]);
      expect(o.code).toBe(1);
      expect(o.out).toContain("leaf not found");
      console.log(`outsider sees: root ${b.root} count ${b.count}`);
    } finally { p.kill(); await p.exited; }
  });
});
