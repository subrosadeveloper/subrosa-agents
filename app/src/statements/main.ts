// Statements service: `bun run statements` (HTTP + daily job at 00:15 UTC) or `bun run statements --once`.
// Refuses to start when the reporter is not the book's reporter on chain (R8).
import { bindKeyRole, keyRole } from "../enclave/keyroles";
import { loadDeployments } from "../../../sdk/src/deployments";
import { processEnv } from "../config";
import { ReplayLog } from "../enclave/replay";
import { DstackSealer, fromUtf8, utf8, type Sealer } from "../enclave/sealer";
import { reporterSigner } from "../enclave/vault";
import { Board } from "./chain";
import { loadStatementsConfig, StatementsConfigError, type StatementsConfig } from "./config";
import type { NavMemory } from "./content";
import { HolderRegistry } from "./holders";
import { hlReader } from "./hl-reader";
import { statementsApi } from "./http";
import { bindStatements, DAY_MS, ReporterMismatchError, RUN_AT_UTC_MS, StatementsJob } from "./job";
import { PgStore } from "./store";
import { WeeklyAttestationJob } from "./weekly";
import { weeklyGate, type ClaimReader } from "../enclave/subscription";
import { claimReaderFromEnv } from "../enclave/claims-env";
import { fileTagReader } from "../enclave/subtags";
import { brand } from "../../../sdk/src/brands/active";
import type { Hex } from "./types";

async function makeSealer(c: StatementsConfig): Promise<Sealer> {
  if (c.STATEMENTS_SEALER === "dstack") return new DstackSealer(c.STATEMENTS_DATA_DIR);
  const { DevSealer } = await import("../enclave/sealer-dev");
  return new DevSealer(c.STATEMENTS_DATA_DIR);
}

/** `space`: the daily book's NAV history and the weekly book's are kept apart (weekly PnL is week over week). */
const sealedNav = (s: Sealer, space = "nav"): NavMemory => {
  const n = (a: string, v: string) => `statements/${space}/${a.toLowerCase()}/${v}`;
  return { get: async (a, v) => ((await s.has(n(a, v))) ? Number(fromUtf8(await s.unseal(n(a, v)))) : null),
    set: async (a, v, x) => { await s.seal(n(a, v), utf8(String(x))); } };
};

/** Who may register as a statements holder: with the tags volume, a master whose tag file the trading enclave wrote
 *  (it has a seat); without it, any signed master on testnet and nobody on mainnet (fail closed). */
export function holderAdmit(net: "testnet" | "mainnet", tags?: { get(m: string): Promise<Hex | null> }): (m: Hex) => Promise<boolean> {
  return tags ? async (m) => (await tags.get(m)) !== null : async () => net !== "mainnet";
}

/** `claims`: the subscription claim reader for the weekly Plus check. Unset: the same chain reader the enclave's plan
 *  gate uses, from SUBSCRIPTION_* (claims-env.ts), reading tags read-only from the subtags volume the enclave writes
 *  (D81, SUBSCRIPTION_TAGS_DIR); with those unset too nobody is Plus,
 *  so a weekly epoch posts the padding leaf only (fail closed). The weekly job runs only when STATEMENTS_WEEKLY_BOOK_ID is set. */
export async function start(env: Record<string, string | undefined> = processEnv(), argv: string[] = process.argv.slice(2), claims?: ClaimReader) {
  const c = loadStatementsConfig(env);
  // the reporter container: it may derive the reporter key, never the agent root or the keeper key (keyroles.ts)
  const sealer = bindKeyRole(await makeSealer(c), keyRole(env.ENCLAVE_KEY_ROLE, "reporter"));
  const reporter = await reporterSigner(sealer);
  // launch stage 1: the public reporter address, logged before any chain read so the owner can read it from the CVM
  // logs and open the receipt books with it while this service still refuses (no book yet). Never a key.
  console.log(`statements reporter=${reporter.address}`);
  const fromEnv = claimReaderFromEnv(env, sealer, "reporter");
  const read = claims ?? fromEnv?.read; // AV2-I4: the weekly gate reads the chain, not "nobody"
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
  const weeklyBookId = c.STATEMENTS_WEEKLY_BOOK_ID as Hex | undefined;
  const weekly = weeklyBookId ? new WeeklyAttestationJob({ bookId: weeklyBookId, board, reporter, store, log: new ReplayLog(sealer, c.STATEMENTS_DATA_DIR),
    holders: () => holders.list(), readers: c.STATEMENTS_VENUE_READS === "on" ? { "hl-tradexyz": hlReader(c) } : {},
    bookOpenedMs: Date.parse(`${c.STATEMENTS_WEEKLY_BOOK_OPENED}T00:00:00Z`), nav: sealedNav(sealer, "weekly-nav"),
    weeklyFor: weeklyGate(brand.plans, read ?? (async () => null)),
    alert: (m) => console.log(`ALERT statements weekly: ${m}`) }) : null;
  await weekly?.checkReporter(); // the weekly book must name the same reporter (R8)
  if (argv.includes("--once")) {
    const r = await job.runJob(Date.now());
    console.log(`statements once: posted=${r.posted.join(",") || "-"} skipped=${r.skipped || "-"}`);
    if (weekly) { const w = await weekly.runJob(Date.now()); console.log(`statements weekly once: posted=${w.posted.join(",") || "-"} skipped=${w.skipped || "-"}`); }
    await store.close();
    return null;
  }
  // holder registration (register.ts): only a master the trading enclave seated, i.e. one whose subscription tag it
  // wrote to the subtags volume (D81). With no tags volume a testnet or local reporter admits any signed master; a
  // mainnet reporter without it admits nobody (fail closed). The tags volume admits even with SUBSCRIPTION_* unset.
  const tagsDir = env.SUBSCRIPTION_TAGS_DIR || undefined;
  const tags = fromEnv?.tags ?? (tagsDir ? fileTagReader(tagsDir) : undefined); // the volume alone is enough to admit
  const admit = holderAdmit(c.STATEMENTS_NET, tags);
  const app = statementsApi({ store, bookId, corsOrigins: c.STATEMENTS_CORS_ORIGINS, ...(weeklyBookId ? { weeklyBookId } : {}), register: { registry: holders, admit } });
  const server = Bun.serve({ port: c.STATEMENTS_PORT, hostname: c.STATEMENTS_HOST, fetch: app.fetch });
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = () => {
    const now = Date.now(), next = Math.floor((now - RUN_AT_UTC_MS) / DAY_MS) * DAY_MS + DAY_MS + RUN_AT_UTC_MS;
    timer = setTimeout(async () => {
      try { const r = await job.runJob(Date.now()); console.log(`statements: posted=${r.posted.join(",") || "-"} skipped=${r.skipped || "-"}`); }
      catch (e) { console.log(e instanceof ReporterMismatchError ? "ALERT statements: reporter mismatch, job stopped" : "ALERT statements: run failed"); }
      if (weekly) {
        // the weekly book after the daily one: its targetEpoch is the last week that has ended, so a daily call posts
        // each week once (a repeat run finds it posted)
        try { const w = await weekly.runJob(Date.now()); console.log(`statements weekly: posted=${w.posted.join(",") || "-"} skipped=${w.skipped || "-"}`); }
        catch (e) { console.log(e instanceof ReporterMismatchError ? "ALERT statements weekly: reporter mismatch" : "ALERT statements weekly: run failed"); }
      }
      schedule();
    }, next - now);
  };
  schedule();
  console.log(`statements up chain=${chainId} port=${server.port} reporter=${reporter.address} weekly=${weeklyBookId ? "on" : "off"} plans=${read ? "chain" : "off"}`);
  return { server, stop: () => { if (timer) clearTimeout(timer); server.stop(true); void store.close(); } };
}

