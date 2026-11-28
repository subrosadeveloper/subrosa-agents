// Shared helpers for the statements tests. Each anvil is started on a random free port and only that pid is stopped.
// Reporter keys live in a DevSealer under ~/.subrosa/statements-test/<run>/ (mode 600 root file, outside every repo)
// and are never printed. Admin transactions use anvil's unlocked default account (no key handled here).
import { setDefaultTimeout } from "bun:test";
import { spawnAnvil } from "../../../test-support/spawn-anvil";
import { foundryBin } from "../../../test-support/foundry-bin";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { createPublicClient, createWalletClient, http, parseEther, toHex, type PublicClient } from "viem";
import { foundry } from "viem/chains";
import { receiptSecret, rootFromSignature } from "../../../sdk/src/derive";
import { statementKeyPair } from "../../../sdk/src/statementkey";
import { DevSealer } from "../../src/enclave/sealer-dev";
import { MemorySealer } from "../../src/enclave/sealer";
import { ReplayLog } from "../../src/enclave/replay";
import { KeyVault, type ReporterSigner } from "../../src/enclave/vault";
import { Board, RECEIPT_BOARD_ABI } from "../../src/statements/chain";
import type { Holder } from "../../src/statements/holders";
import { MemoryStore } from "../../src/statements/store";
import { StatementsJob, type JobDeps } from "../../src/statements/job";
import type { Hex } from "../../src/statements/types";

setDefaultTimeout(120_000);
export const ANVIL = foundryBin("anvil");
export const ADMIN = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as Hex; // public anvil account 0
export const REPO = join(import.meta.dir, "../../..");
export const TEST_HOME = join(homedir(), ".subrosa/statements-test");

export async function freePort(): Promise<number> {
  for (let i = 0; i < 50; i++) {
    const p = 20000 + Math.floor(Math.random() * 30000);
    const ok = await new Promise<boolean>((res) => { const s = createServer().once("error", () => res(false)).listen(p, "127.0.0.1", () => s.close(() => res(true))); });
    if (ok) return p;
  }
  throw new Error("no free port");
}

export interface Anvil { rpc: string; client: PublicClient; stop(): Promise<void> }
export async function startAnvil(chainId = 31337): Promise<Anvil> {
  const port = await freePort();
  const proc = await spawnAnvil(["--port", String(port), "--chain-id", String(chainId), "--silent"]);
  const rpc = `http://127.0.0.1:${port}`;
  const client = createPublicClient({ chain: { ...foundry, id: chainId }, transport: http(rpc), pollingInterval: 50 }) as PublicClient;
  for (let i = 0; ; i++) {
    try { await client.getChainId(); break; } catch { if (i > 100) throw new Error("anvil did not start"); await Bun.sleep(100); }
  }
  return { rpc, client, stop: async () => { proc.kill(); } };
}

const admin = (a: Anvil) => createWalletClient({ account: ADMIN, chain: { ...foundry, id: 31337 }, transport: http(a.rpc), pollingInterval: 50 });

export async function deployBoard(a: Anvil): Promise<Hex> {
  const art = JSON.parse(readFileSync(join(REPO, "contracts/out/ReceiptBoard.sol/ReceiptBoard.json"), "utf8"));
  const hash = await admin(a).deployContract({ abi: RECEIPT_BOARD_ABI, bytecode: art.bytecode.object });
  return (await a.client.waitForTransactionReceipt({ hash })).contractAddress as Hex;
}

export async function openBook(a: Anvil, board: Hex, reporter: Hex, salt: Hex = toHex(randomBytes(32))): Promise<Hex> {
  const w = admin(a);
  const hash = await w.writeContract({ address: board, abi: RECEIPT_BOARD_ABI, functionName: "openBook", args: [salt, reporter, `0x${"11".repeat(32)}`, 86400n] });
  await a.client.waitForTransactionReceipt({ hash });
  return (await a.client.readContract({ address: board, abi: RECEIPT_BOARD_ABI, functionName: "bookId", args: [ADMIN, salt] })) as Hex;
}

export async function queueRotation(a: Anvil, board: Hex, id: Hex, reporter: Hex) {
  const hash = await admin(a).writeContract({ address: board, abi: RECEIPT_BOARD_ABI, functionName: "queueRotation", args: [id, reporter, `0x${"22".repeat(32)}`] });
  await a.client.waitForTransactionReceipt({ hash });
}

export async function fund(a: Anvil, addr: Hex, eth = "10") {
  await a.client.request({ method: "anvil_setBalance" as never, params: [addr, toHex(parseEther(eth))] as never });
}

/** A reporter from a DevSealer in a fresh dir under ~/.subrosa/statements-test (keys never printed). */
export async function devReporter(): Promise<{ dir: string; sealer: DevSealer; reporter: ReporterSigner; cleanup(): void }> {
  mkdirSync(TEST_HOME, { recursive: true, mode: 0o700 });
  const dir = join(TEST_HOME, `run-${process.pid}-${randomBytes(4).toString("hex")}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const sealer = new DevSealer(dir);
  const reporter = await (await KeyVault.open(sealer)).reporter();
  return { dir, sealer, reporter, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export async function memReporter(): Promise<ReporterSigner> { return (await KeyVault.open(new MemorySealer())).reporter(); }

/** A holder as the web app derives it: wallet root -> receipt secret + statement key pair. */
export function makeHolder(i: number, venues: string[] = []) {
  const root = rootFromSignature(toHex(randomBytes(65)));
  const keys = statementKeyPair(root, 0);
  const holder: Holder = { masterId: toHex(randomBytes(20)), label: `account ${i}`, secret: receiptSecret(root, 0), statementPublicKey: keys.publicKey, venues };
  return { root, holder, privateKey: keys.privateKey };
}

export const D = (s: string) => Date.parse(`${s}T00:00:00Z`);

export function makeJob(over: Partial<JobDeps> & Pick<JobDeps, "bookId" | "board" | "reporter">) {
  const alerts: string[] = [];
  const store = over.store ?? new MemoryStore();
  const log = over.log ?? new ReplayLog(new MemorySealer(), null);
  const holders = over.holders ?? (async () => []);
  const job = new StatementsJob({ readers: {}, bookOpenedMs: D("2026-11-01") + 3_600_000, alert: (m) => alerts.push(m), ...over, store, log, holders });
  return { job, alerts, store, log };
}

export async function chainSetup(n = 0) {
  const a = await startAnvil();
  const boardAddr = await deployBoard(a);
  const reporter = await memReporter();
  await fund(a, reporter.address);
  const bookId = await openBook(a, boardAddr, reporter.address);
  const board = new Board(boardAddr, a.client);
  const holders = Array.from({ length: n }, (_, i) => makeHolder(i));
  return { a, board, boardAddr, reporter, bookId, holders };
}

import type { StatementV1 } from "../../src/statements/types";
export const stmt = (epoch: number, account = "a"): StatementV1 => ({ v: 1, epoch, day: "2026-11-02", account, navUsd: "0.00", pnlUsd: "0.00", venues: [] });

import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
/** A throwaway Postgres cluster on a random port (TCP on 127.0.0.1 only, trust auth); stop() stops only it. */
export async function startPostgres(): Promise<{ url: string; stop(): Promise<void> }> {
  // Homebrew on a Mac; Debian/Ubuntu (the public CI runner) keep initdb and pg_ctl off PATH in /usr/lib/postgresql/<v>/bin.
  const deb = (() => { try { return readdirSync("/usr/lib/postgresql").filter((v) => /^\d+$/.test(v)).sort((a, b) => +b - +a).map((v) => `/usr/lib/postgresql/${v}/bin`); } catch { return []; } })();
  const bin = (n: string) => [`/opt/homebrew/opt/postgresql@16/bin/${n}`, `/opt/homebrew/bin/${n}`, ...deb.map((d) => `${d}/${n}`)].find((p) => Bun.file(p).size > 0) ?? n;
  const dir = mkdtempSync(join(tmpdir(), "subrosa-pg-"));
  const data = join(dir, "data"), port = await freePort();
  const sh = async (cmd: string[]) => { const p = Bun.spawn(cmd, { stdout: "ignore", stderr: "pipe", env: { ...process.env, LC_ALL: "C", LANG: "C" } }); const code = await p.exited; if (code) throw new Error(`${cmd[0]} failed: ${(await new Response(p.stderr).text()).slice(0, 200)}`); };
  try {
    await sh([bin("initdb"), "-D", data, "-U", "postgres", "-A", "trust", "--no-sync", "--locale=C", "-E", "UTF8"]);
    await sh([bin("pg_ctl"), "-D", data, "-l", join(dir, "log"), "-w", "-o", `-p ${port} -c listen_addresses=127.0.0.1 -c unix_socket_directories=''`, "start"]);
  } catch (e) { rmSync(dir, { recursive: true, force: true }); throw e; }
  return { url: `postgres://postgres@127.0.0.1:${port}/postgres`, stop: async () => { await sh([bin("pg_ctl"), "-D", data, "-m", "fast", "-w", "stop"]).catch(() => {}); rmSync(dir, { recursive: true, force: true }); } };
}
