// `bun run bot`. Env file in, long polling out. BOT_DRY_RUN=1 replays a recorded update file against a stub enclave.
import { readFileSync } from "node:fs";
import { EXIT_CONFIG, processEnv, safeConfigSummary } from "../config";
import { parseBotEnv } from "../bot/config";
import { handleUpdate } from "../bot/core";
import { MemoryStore, pgStore } from "../bot/store";
import { httpEnclave } from "../bot/enclaveClient";
import { keyExpiring, statementReady } from "../bot/push";
import { tgApi } from "../bot/tg";
import type { BotDeps, EnclaveClient, TgUpdate } from "../bot/types";

let env: ReturnType<typeof parseBotEnv>;
try { env = parseBotEnv(processEnv()); } catch (e) {
  console.error(`bot: refusing to start: ${(e as Error).message}`);
  process.exit(EXIT_CONFIG);
}
console.error(`bot: config ${safeConfigSummary(env)}`);
const cfg = { webOrigin: env.BOT_WEB_ORIGIN, guideUrl: env.BOT_GUIDE_URL };
const log = (line: string) => console.error(`bot: ${line}`); // event names only

/** Dry-run stub: any code starting with "GOOD" redeems once; it returns a fixed rounded status. */
function stubEnclave(): EnclaveClient {
  const used = new Set<string>(); let n = 0;
  return {
    async redeem(code) { if (!code.startsWith("GOOD") || used.has(code)) return { ok: false, reason: "bad_code" }; used.add(code); return { ok: true, linkId: `stub${++n}`.padEnd(32, "0") }; },
    async status() { return { mandate: "steady", positions: "1-3", drawdown: "under 1%", keys: [{ venue: "hl-tradexyz", state: "this week" }] }; },
    async unlink() { return true; },
  };
}

if (env.BOT_DRY_RUN) {
  const i = process.argv.indexOf("--updates");
  if (i < 0 || !process.argv[i + 1]) throw new Error("bot: --updates <file> is needed with BOT_DRY_RUN=1");
  const ups = JSON.parse(readFileSync(process.argv[i + 1], "utf8")) as TgUpdate[];
  const deps: BotDeps = { store: new MemoryStore(), enclave: stubEnclave(), cfg, now: Date.now, log, tries: new Map() };
  for (const u of ups) for (const s of await handleUpdate(u, deps)) console.log(JSON.stringify(s));
  console.log(JSON.stringify({ dryRun: "done", updates: ups.length }));
} else {
  const tg = tgApi(env.BOT_TOKEN!);
  const deps: BotDeps = {
    store: env.BOT_DATABASE_URL ? await pgStore(env.BOT_DATABASE_URL) : new MemoryStore(),
    enclave: httpEnclave(env.BOT_ENCLAVE_URL!, env.BOT_ENCLAVE_TOKEN!), cfg, now: Date.now, log, tries: new Map(),
  };
  const sent = new Set<string>();
  let lastEpoch = 0, offset = 0;
  const safe = async (f: () => Promise<void>) => { try { await f(); } catch (e) { log(`loop error: ${(e as Error).message.slice(0, 80)}`); } };
  setInterval(() => safe(async () => { for (const m of await keyExpiring(deps, sent)) await tg.send(m); }), 3_600_000);
  if (env.BOT_STATEMENTS_URL) setInterval(() => safe(async () => {
    const base = env.BOT_STATEMENTS_URL!.replace(/\/+$/, "");
    const lat = (await (await fetch(`${base}/v1/epochs/latest`)).json()) as { epoch?: number };
    if (!lat.epoch || lat.epoch <= lastEpoch) return;
    const first = lastEpoch === 0; lastEpoch = lat.epoch;
    if (first) return; // do not announce an old epoch on boot
    const b = (await (await fetch(`${base}/v1/epochs/${lat.epoch}/bundle`)).json()) as { day?: string };
    if (b.day) for (const m of await statementReady(b.day, deps)) await tg.send(m);
  }), 60_000);
  for (;;) {
    await safe(async () => {
      for (const u of await tg.updates(offset)) { offset = u.update_id + 1; for (const m of await handleUpdate(u, deps)) await tg.send(m); }
    });
    await Bun.sleep(env.BOT_POLL_MS);
  }
}
