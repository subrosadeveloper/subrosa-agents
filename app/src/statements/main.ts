// Statements service: `bun run statements` (HTTP + daily job at 00:15 UTC) or `bun run statements --once`.
// Refuses to start when the reporter is not the book's reporter on chain (R8).
import { loadDeployments } from "../../../sdk/src/deployments";
import { HyperliquidAdapter } from "../venues/hyperliquid";
import { ReplayLog } from "../enclave/replay";
import { DstackSealer, fromUtf8, utf8, type Sealer } from "../enclave/sealer";
import { KeyVault } from "../enclave/vault";
import { Board } from "./chain";
import { loadStatementsConfig, StatementsConfigError, type StatementsConfig } from "./config";
import type { NavMemory, VenueReader } from "./content";
import { HolderRegistry } from "./holders";
import { statementsApi } from "./http";
import { bindStatements, DAY_MS, ReporterMismatchError, RUN_AT_UTC_MS, StatementsJob } from "./job";
import { PgStore } from "./store";
import type { Hex } from "./types";

async function makeSealer(c: StatementsConfig): Promise<Sealer> {
  if (c.STATEMENTS_SEALER === "dstack") return new DstackSealer(c.STATEMENTS_DATA_DIR);
  const { DevSealer } = await import("../enclave/sealer-dev");
  return new DevSealer(c.STATEMENTS_DATA_DIR);
}

/** Read-only Hyperliquid view of a master (public info endpoint). Its signer refuses to sign: no trading key here. */
function hlReader(c: StatementsConfig): VenueReader {
  const noSign = { address: `0x${"0".repeat(40)}` as Hex, signTypedData: async () => { throw new Error("read-only"); } };
  return { venue: "hl-tradexyz", async read(masterId, start) {
    const a = new HyperliquidAdapter({ net: c.STATEMENTS_NET, dex: c.STATEMENTS_HL_DEX, master: masterId as Hex, agent: noSign });
    const [navUsd, pos, fills] = await Promise.all([a.equityUsd(), a.positions(), a.fills(start)]);
    return { navUsd, positions: pos.map((p) => ({ market: p.market, notionalUsd: p.sizeUsd })), fills };
  } };
}

const sealedNav = (s: Sealer): NavMemory => {
  const n = (a: string, v: string) => `statements/nav/${a.toLowerCase()}/${v}`;
  return { get: async (a, v) => ((await s.has(n(a, v))) ? Number(fromUtf8(await s.unseal(n(a, v)))) : null),
    set: async (a, v, x) => { await s.seal(n(a, v), utf8(String(x))); } };
};

export async function start(env: Record<string, string | undefined> = process.env, argv: string[] = process.argv.slice(2)) {
  const c = loadStatementsConfig(env);
  const sealer = await makeSealer(c);
  const reporter = await (await KeyVault.open(sealer)).reporter();
  const board = new Board(loadDeployments(c.STATEMENTS_CHAIN_ID, c.STATEMENTS_DEPLOYMENTS_DIR).ReceiptBoard, c.STATEMENTS_RPC_URL);
  const chainId = await board.client.getChainId();
  if (chainId !== c.STATEMENTS_CHAIN_ID) throw new StatementsConfigError(`STATEMENTS_RPC_URL is chain ${chainId}, not ${c.STATEMENTS_CHAIN_ID}`);
  const store = new PgStore(c.STATEMENTS_DATABASE_URL);
  await store.init();
  const holders = new HolderRegistry(sealer);
  const bookId = c.STATEMENTS_BOOK_ID as Hex;
  const job = new StatementsJob({ bookId, board, reporter, store, log: new ReplayLog(sealer, c.STATEMENTS_DATA_DIR),
    holders: () => holders.list(), readers: c.STATEMENTS_VENUE_READS === "on" ? { "hl-tradexyz": hlReader(c) } : {},
    bookOpenedMs: Date.parse(`${c.STATEMENTS_BOOK_OPENED}T00:00:00Z`), nav: sealedNav(sealer),
    alert: (m) => console.log(`ALERT statements: ${m}`) });
  bindStatements(job);
  await job.checkReporter(); // throws ReporterMismatchError: refuse to start
  if (argv.includes("--once")) {
    const r = await job.runJob(Date.now());
    console.log(`statements once: posted=${r.posted.join(",") || "-"} skipped=${r.skipped || "-"}`);
    await store.close();
    return null;
  }
  const app = statementsApi({ store, bookId, corsOrigins: c.STATEMENTS_CORS_ORIGINS });
  const server = Bun.serve({ port: c.STATEMENTS_PORT, hostname: c.STATEMENTS_HOST, fetch: app.fetch });
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = () => {
    const now = Date.now(), next = Math.floor((now - RUN_AT_UTC_MS) / DAY_MS) * DAY_MS + DAY_MS + RUN_AT_UTC_MS;
    timer = setTimeout(async () => {
      try { const r = await job.runJob(Date.now()); console.log(`statements: posted=${r.posted.join(",") || "-"} skipped=${r.skipped || "-"}`); }
      catch (e) { console.log(e instanceof ReporterMismatchError ? "ALERT statements: reporter mismatch, job stopped" : "ALERT statements: run failed"); }
      schedule();
    }, next - now);
  };
  schedule();
  console.log(`statements up chain=${chainId} port=${server.port} reporter=${reporter.address}`);
  return { server, stop: () => { if (timer) clearTimeout(timer); server.stop(true); void store.close(); } };
}

if (import.meta.main) {
  start().then((r) => { if (!r) process.exit(0); }).catch((e) => {
    const why = e instanceof StatementsConfigError || e instanceof ReporterMismatchError ? e.message : "startup error";
    console.error(`refusing to start: ${why}`);
    process.exit(1);
  });
}
