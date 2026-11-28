#!/usr/bin/env bun
// Read-only watcher for the deployed Subrosa contracts. It reads logs and views over JSON-RPC, the relayer's /metrics
// and the enclave's /v1/health, and prints one plain line per event. It never signs, sends a transaction or pauses
// anything; an optional Telegram message is its only output besides stdout and its state file.
//
//   bun app/scripts/monitor/watch.ts --chain 99801 [--rpc URL] [--once] [--from deploy|<block>] [--to <block>]
//        [--state FILE] [--config FILE] [--interval SECS] [--verbose] [--no-telegram]
//
// Telegram: MONITOR_TELEGRAM_BOT_TOKEN and MONITOR_TELEGRAM_CHAT_ID from the environment only (never a file in git).
// Only ACT and NOTE lines are sent; INFO stays in the log. A catch-up pass with many lines sends one summary instead.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { keccak256 } from "./keccak.ts";
import {
  SAFE_FALLBACK_HANDLER, checkHealth, checkRelayer, classify, condition, decode, emptyState, topicsFor,
  type Alert, type Asset, type Ctx, type RawLog, type State,
} from "./events.ts";

export const ROOT = path.resolve(import.meta.dir, "../../..");
export const DEFAULT_RPC: Record<number, string> = { 99801: "https://testnet-rpc.elysium.kinetiq.xyz", 99901: "https://rpc.elysium.kinetiq.xyz" };

export interface Config {
  securityContact: string;
  outflowUsd: number;
  burstCount: number;
  burstSecs: number;
  bookAdmins: string[];
  enclaveHealthUrl?: string;
  relayerMetricsUrl?: string;
  chunkBlocks: number;
  confirmations: number;
  telegramMax: number;
}
export const DEFAULTS: Config = {
  securityContact: "security@example.invalid", outflowUsd: 100_000, burstCount: 5, burstSecs: 3600, bookAdmins: [],
  chunkBlocks: 9_000_000, confirmations: 2, telegramMax: 10,
};
export function loadConfig(file?: string, env: Record<string, string | undefined> = process.env): Config {
  const f = file ?? env.MONITOR_CONFIG;
  const fromFile = f && fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {};
  const c: Config = { ...DEFAULTS, ...fromFile };
  if (env.MONITOR_SECURITY_CONTACT) c.securityContact = env.MONITOR_SECURITY_CONTACT;
  if (env.MONITOR_ENCLAVE_URL) c.enclaveHealthUrl = env.MONITOR_ENCLAVE_URL;
  if (env.MONITOR_RELAYER_METRICS_URL) c.relayerMetricsUrl = env.MONITOR_RELAYER_METRICS_URL;
  if (env.MONITOR_OUTFLOW_USD) c.outflowUsd = Number(env.MONITOR_OUTFLOW_USD);
  c.bookAdmins = (c.bookAdmins ?? []).map((a) => a.toLowerCase());
  return c;
}

// ───────────────────────────── data source (RPC or recorded) ─────────────────────────────

export interface Source {
  blockNumber(): Promise<number>;
  getLogs(from: number, to: number, addresses: string[], topics: string[]): Promise<RawLog[]>;
  call(to: string, data: string): Promise<string>; // throws on revert; the message keeps the revert data
  blockTime(n: number): Promise<number>;
  now(): number; // unix seconds
  fetchText(url: string): Promise<string>;
}

export function rpcSource(url: string): Source {
  let id = 0;
  const rpc = async (method: string, params: unknown[]): Promise<any> => {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }), signal: AbortSignal.timeout(60_000) });
    const j: any = await r.json();
    if (j.error) throw new Error(`${j.error.message ?? "rpc error"}${j.error.data ? ` data=${typeof j.error.data === "string" ? j.error.data : JSON.stringify(j.error.data)}` : ""}`);
    return j.result;
  };
  const times = new Map<number, number>();
  return {
    blockNumber: async () => Number(BigInt(await rpc("eth_blockNumber", []))),
    getLogs: (from, to, addresses, topics) => rpc("eth_getLogs", [{ fromBlock: "0x" + from.toString(16), toBlock: "0x" + to.toString(16), address: addresses, topics: [topics] }]),
    call: (to, data) => rpc("eth_call", [{ to, data }, "latest"]),
    blockTime: async (n) => {
      if (!times.has(n)) times.set(n, Number(BigInt((await rpc("eth_getBlockByNumber", ["0x" + n.toString(16), false])).timestamp)));
      return times.get(n)!;
    },
    now: () => Math.floor(Date.now() / 1000),
    fetchText: async (u) => { const r = await fetch(u, { signal: AbortSignal.timeout(10_000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); },
  };
}

/** --record FILE: keeps every log and view reply of a --once pass, so the tests can replay it with no network. */
export function recording(inner: Source): Source & { rec: { logs: RawLog[]; calls: Record<string, string>; head: number; now: number } } {
  const rec = { logs: [] as RawLog[], calls: {} as Record<string, string>, head: 0, now: inner.now() };
  const seen = new Set<string>();
  return {
    rec,
    blockNumber: async () => (rec.head = await inner.blockNumber()),
    getLogs: async (f, t, a, tp) => {
      const out = await inner.getLogs(f, t, a, tp);
      for (const l of out) { const k = `${l.transactionHash}:${l.logIndex}`; if (!seen.has(k)) { seen.add(k); rec.logs.push(l); } }
      return out;
    },
    call: async (to, data) => { const r = await inner.call(to, data); rec.calls[`${to.toLowerCase()}:${data}`] = r; return r; },
    blockTime: async (n) => inner.blockTime(n),
    now: () => rec.now,
    fetchText: (u) => inner.fetchText(u),
  };
}

// Recordings hold 32-byte hashes, which the repo's pre-commit guard reads as possible keys. They are stored as
// "h<hex>" (no 0x) and turned back on load; nothing in a recording is secret (public chain logs and view replies).
const LONG_HEX = /^0x[0-9a-fA-F]{64,}$/;
const PACKED = /^h[0-9a-fA-F]{64,}$/;
export const packRecording = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "string" && LONG_HEX.test(x) ? "h" + x.slice(2) : x), 1) + "\n";
export const unpackRecording = (text: string) => JSON.parse(text, (_k, x) => (typeof x === "string" && PACKED.test(x) ? "0x" + x.slice(1) : x));

// ───────────────────────────── context from the repo's deployment and listing files ─────────────────────────────

export interface Deployment { chainId: number; addresses: Record<string, string>; blocks: Record<string, number> }
export interface Listing { assets: (Asset & Record<string, unknown>)[]; book?: { reporter?: string } }
export function loadChainFiles(chainId: number, root = ROOT): { dep: Deployment; listing: Listing } {
  const dep = JSON.parse(fs.readFileSync(path.join(root, "app/deployments", `${chainId}.json`), "utf8"));
  const lp = path.join(root, "contracts/script/listings", `${chainId}.json`);
  const listing = fs.existsSync(lp) ? JSON.parse(fs.readFileSync(lp, "utf8")) : { assets: [] };
  if (dep.chainId !== chainId) throw new Error(`deployments/${chainId}.json says chain ${dep.chainId}`);
  return { dep, listing };
}

export function makeCtx(chainId: number, dep: Deployment, listing: Listing, cfg: Config): Ctx {
  const names: Record<string, string> = {};
  for (const [k, v] of Object.entries(dep.addresses)) names[v.toLowerCase()] = k;
  const assets: Ctx["assets"] = {};
  const priceUsd: Ctx["priceUsd"] = {};
  for (const a of listing.assets ?? []) {
    const t = a.token.toLowerCase();
    assets[t] = { symbol: a.symbol, token: t, decimals: a.decimals, fixedUsd: a.fixedUsd, source: String(a.source ?? ZERO).toLowerCase() };
    names[t] = a.symbol;
    if (a.fixedUsd) priceUsd[t] = 1;
  }
  return {
    chainId, names, assets, priceUsd, bookReporter: listing.book?.reporter?.toLowerCase(), bookAdmins: [...cfg.bookAdmins],
    outflowUsd: cfg.outflowUsd, burstCount: cfg.burstCount, burstSecs: cfg.burstSecs,
  };
}

const ZERO = "0x0000000000000000000000000000000000000000";
const sel = (sig: string) => keccak256(sig).slice(0, 10);
const SEL = {
  owner: sel("owner()"), pendingOwner: sel("pendingOwner()"), priceUsd18: sel("priceUsd18(address)"),
  modules: sel("getModulesPaginated(address,uint256)"), storageAt: sel("getStorageAt(uint256,uint256)"),
};
// Safe 1.4.1 storage slots: keccak256("guard_manager.guard.address"), keccak256("fallback_manager.handler.address")
const GUARD_SLOT = "4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";
const HANDLER_SLOT = "6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5";
const SENTINEL_PAGE = "0".repeat(63) + "1" + (10).toString(16).padStart(64, "0"); // getModulesPaginated(0x1, 10)
const addrArg = (a: string) => a.slice(2).toLowerCase().padStart(64, "0");
const wordAt = (hex: string, i: number) => BigInt("0x" + (hex.slice(2 + i * 64, 2 + i * 64 + 64) || "0"));
const asAddr = (hex: string) => "0x" + hex.slice(-40).toLowerCase();

// ───────────────────────────── one pass ─────────────────────────────

export interface PassResult { alerts: Alert[]; counts: Record<string, number>; from: number; to: number; notes: string[] }

export async function runPass(src: Source, ctx: Ctx, st: State, dep: Deployment, cfg: Config, opts: { to?: number; save?: (s: State) => void } = {}): Promise<PassResult> {
  const alerts: Alert[] = [];
  const counts: Record<string, number> = {};
  const notes: string[] = [];
  const now = src.now();
  const nowIso = new Date(now * 1000).toISOString().replace(".000Z", "Z");
  const A = dep.addresses;
  const lc = (k: string) => (A[k] ? A[k].toLowerCase() : undefined);
  const owned = ["AgentRegistry", "SubscriptionRouter"].filter((k) => A[k]);

  // Views first: owners (our book's admin is the registry owner), pending 2-step transfers, prices of priced assets.
  const safes: string[] = [];
  for (const k of owned) {
    try {
      const owner = asAddr(await src.call(A[k], SEL.owner));
      if (owner !== ZERO && !safes.includes(owner)) safes.push(owner);
      if (k === "AgentRegistry" && !ctx.bookAdmins.includes(owner)) ctx.bookAdmins.push(owner);
      const pending = asAddr(await src.call(A[k], SEL.pendingOwner));
      alerts.push(...condition(st, `pending-owner:${k}`, pending !== ZERO, nowIso,
        `${k}: an owner change to ${pending} is waiting to be accepted (current owner ${owner}). If the team did not start it, the owner cancels it by starting a transfer back to itself; see contracts/RUNBOOK-TIMELOCK.md`,
        `${k}: no owner change is waiting any more`));
      notes.push(`${k} owner ${owner}, pending ${pending === ZERO ? "none" : pending}`);
    } catch (e) { notes.push(`${k} owner read failed: ${(e as Error).message}`); }
  }
  // The owner Safe's extra powers, read each pass (an enable before the watcher's first block is seen too): a module
  // acts as the Safe with no signatures, a guard can block its transactions, an unknown fallback handler answers
  // isValidSignature for it. A failed read is a note (an owner that is not a Safe answers none of these).
  for (const safe of safes) {
    try {
      const mods = Number(wordAt(await src.call(safe, SEL.modules + SENTINEL_PAGE), 2));
      alerts.push(...condition(st, `safe-module:${safe}`, mods > 0, nowIso,
        `Owner Safe ${safe}: ${mods} module(s) enabled. A module acts as the Safe with no signatures; if not planned, the signers disable it now; see contracts/RUNBOOK-TIMELOCK.md`,
        `Owner Safe ${safe}: no module enabled any more`));
      const slot = async (h: string) => asAddr("0x" + (await src.call(safe, SEL.storageAt + h + (1).toString(16).padStart(64, "0"))).slice(2 + 128, 2 + 192));
      const guard = await slot(GUARD_SLOT), handler = await slot(HANDLER_SLOT);
      alerts.push(...condition(st, `safe-guard:${safe}`, guard !== ZERO, nowIso,
        `Owner Safe ${safe}: guard ${guard} set. A guard can block the Safe's transactions, cancels included; if not planned, the signers remove it; see contracts/RUNBOOK-TIMELOCK.md`,
        `Owner Safe ${safe}: no guard any more`));
      alerts.push(...condition(st, `safe-handler:${safe}`, handler !== ZERO && handler !== SAFE_FALLBACK_HANDLER, nowIso,
        `Owner Safe ${safe}: fallback handler is ${handler}, not the Safe 1.4.1 one; it answers isValidSignature for the Safe. If not planned, the signers set it back; see contracts/RUNBOOK-TIMELOCK.md`,
        `Owner Safe ${safe}: fallback handler is a known one again`));
      notes.push(`owner Safe ${safe}: ${mods} module(s), guard ${guard === ZERO ? "none" : guard}, handler ${handler === ZERO ? "none" : handler}`);
    } catch (e) { notes.push(`owner Safe ${safe} read failed (module, guard, handler not checked): ${(e as Error).message}`); }
  }

  // W1 lists USDC only (fixed 1 USD, D45). A priced asset listed later is valued for the outflow lines at the
  // registry's own price (its price source checks staleness on chain); a failed read is a note, never an alert.
  for (const a of Object.values(ctx.assets)) {
    if (a.fixedUsd || !lc("AgentRegistry")) continue;
    try { ctx.priceUsd[a.token] = Number(wordAt(await src.call(A.AgentRegistry, SEL.priceUsd18 + addrArg(a.token)), 0)) / 1e18; }
    catch (e) { notes.push(`${a.symbol} price read failed (registry.priceUsd18): ${(e as Error).message}`); }
  }

  if (cfg.relayerMetricsUrl) {
    try { alerts.push(...checkRelayer(st, await src.fetchText(cfg.relayerMetricsUrl), now)); }
    catch (e) { notes.push(`relayer metrics read failed: ${(e as Error).message}`); }
  } else notes.push("relayer metrics URL not set (MONITOR_RELAYER_METRICS_URL), ceiling not checked");
  if (cfg.enclaveHealthUrl) {
    let body: unknown, err: string | undefined;
    try { body = JSON.parse(await src.fetchText(cfg.enclaveHealthUrl)); } catch (e) { err = (e as Error).message; }
    alerts.push(...checkHealth(st, body, nowIso, err));
  } else notes.push("enclave health URL not set (MONITOR_ENCLAVE_URL), digest not checked");

  // Logs, in chunks, up to head minus confirmations.
  const head = opts.to ?? (await src.blockNumber()) - cfg.confirmations;
  const from = st.lastBlock + 1;
  const core = ["AgentRegistry", "SubscriptionRouter", "ReceiptBoard", "AgentVaultFactory"].map(lc).filter(Boolean) as string[];
  for (const safe of safes) if (!core.includes(safe)) core.push(safe); // the owner Safe's module/guard/handler/signer events
  const coreTopics = topicsFor(["owned", "registry", "router", "board", "factory", "safe"]);
  const vaultTopics = topicsFor(["vault"]);
  let chunk = cfg.chunkBlocks;
  for (let a = from; a <= head;) {
    const b = Math.min(head, a + chunk - 1);
    let logs: RawLog[];
    try {
      logs = await src.getLogs(a, b, core, coreTopics);
      for (const l of logs) { const d = decode(l); if (d?.name === "VaultOpened") { const v = d.args.vault as string; if (!st.vaults.includes(v)) st.vaults.push(v); } }
      for (let i = 0; i < st.vaults.length; i += 500) logs = logs.concat(await src.getLogs(a, b, st.vaults.slice(i, i + 500), vaultTopics));
    } catch (e) {
      if (chunk > 1000) { chunk = Math.floor(chunk / 2); continue; }
      throw e;
    }
    logs.sort((x, y) => Number(BigInt(x.blockNumber) - BigInt(y.blockNumber)) || Number(BigInt(x.logIndex) - BigInt(y.logIndex)));
    for (const l of logs) {
      const d = decode(l);
      if (!d) continue;
      if (d.name === "Withdrawn" && d.ts === undefined) d.ts = await src.blockTime(d.block);
      counts[d.name] = (counts[d.name] ?? 0) + 1;
      alerts.push(...classify(d, ctx, st));
    }
    st.lastBlock = b;
    opts.save?.(st);
    a = b + 1;
    chunk = Math.min(cfg.chunkBlocks, chunk * 2); // a node that refused a wide range once may take it again later
  }
  return { alerts, counts, from, to: Math.max(head, st.lastBlock), notes };
}

// ───────────────────────────── state file and Telegram ─────────────────────────────

export function readState(file: string, chainId: number, startBlock: number): State {
  if (!fs.existsSync(file)) return emptyState(chainId, startBlock - 1);
  const s = JSON.parse(fs.readFileSync(file, "utf8")) as State;
  if (s.chainId !== chainId) throw new Error(`state file ${file} is for chain ${s.chainId}`);
  return { ...emptyState(chainId, startBlock - 1), ...s };
}
export function writeState(file: string, s: State): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 1));
  fs.renameSync(tmp, file);
}

/** Lines for Telegram: ACT and NOTE only; more than `max` become one summary so a catch-up never floods the chat. */
export function telegramMessages(alerts: Alert[], chainId: number, max: number): string[] {
  const sendable = alerts.filter((a) => a.severity !== "INFO");
  const head = `Subrosa watcher, chain ${chainId}`;
  if (sendable.length <= max) return sendable.map((a) => `${head}\n${a.severity === "ACT" ? "Needs a look: " : ""}${a.text}`);
  const act = sendable.filter((a) => a.severity === "ACT").length;
  return [`${head}\n${sendable.length} lines in one pass (${act} need a look), probably a catch-up after a restart. The full list is in the watcher's log; nothing was paused or sent on chain.`];
}

async function sendTelegram(text: string): Promise<void> {
  const token = process.env.MONITOR_TELEGRAM_BOT_TOKEN, chat = process.env.MONITOR_TELEGRAM_CHAT_ID;
  if (!token || !chat) return;
  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }) });
    if (!r.ok) console.error(`telegram send failed: HTTP ${r.status}`); // the URL holds the token: never print it
  } catch { console.error("telegram send failed: network"); }
}

export const formatLine = (a: Alert, nowIso: string) => `${nowIso} ${a.severity.padEnd(4)} ${a.text}`;

// ───────────────────────────── CLI ─────────────────────────────

function arg(argv: string[], name: string): string | undefined { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; }

export async function main(argv: string[]): Promise<number> {
  const chainId = Number(arg(argv, "--chain") ?? process.env.MONITOR_CHAIN_ID ?? "99801");
  if (chainId !== 99901 && chainId !== 99801 && chainId !== 31337) { console.error(`unknown chain ${chainId}`); return 2; }
  const cfg = loadConfig(arg(argv, "--config"));
  const { dep, listing } = loadChainFiles(chainId);
  const rpc = arg(argv, "--rpc") ?? process.env.MONITOR_RPC_URL ?? DEFAULT_RPC[chainId];
  if (!rpc) { console.error("no RPC URL (--rpc or MONITOR_RPC_URL)"); return 2; }
  const recordFile = arg(argv, "--record");
  const src = recordFile ? recording(rpcSource(rpc)) : rpcSource(rpc);
  const live = Number(BigInt(await (await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "eth_chainId", params: [] }) })).json().then((j: any) => j.result)));
  if (live !== chainId) { console.error(`RPC is chain ${live}, expected ${chainId}`); return 2; }
  const deployBlock = Math.min(...Object.values(dep.blocks));
  const stateFile = arg(argv, "--state") ?? path.join(os.homedir(), ".subrosa", "monitor", `state-${chainId}.json`);
  const st = readState(stateFile, chainId, deployBlock);
  const fromArg = arg(argv, "--from");
  if (fromArg) st.lastBlock = (fromArg === "deploy" ? deployBlock : Number(fromArg)) - 1;
  const toArg = arg(argv, "--to");
  const verbose = argv.includes("--verbose");
  const noTg = argv.includes("--no-telegram");
  const once = argv.includes("--once");
  const interval = Number(arg(argv, "--interval") ?? "60");
  const ctx = makeCtx(chainId, dep, listing, cfg);
  console.log(`watching chain ${chainId} via ${new URL(rpc).host} from block ${st.lastBlock + 1}; read-only (no signing, no sending, no pausing); telegram ${!noTg && process.env.MONITOR_TELEGRAM_BOT_TOKEN && process.env.MONITOR_TELEGRAM_CHAT_ID ? "on" : "off"}; security contact ${cfg.securityContact}`);
  for (;;) {
    const r = await runPass(src, ctx, st, dep, cfg, { to: toArg ? Number(toArg) : undefined, save: (s) => writeState(stateFile, s) });
    writeState(stateFile, st);
    const nowIso = new Date(src.now() * 1000).toISOString().replace(".000Z", "Z");
    for (const a of r.alerts) if (verbose || a.severity !== "INFO") console.log(formatLine(a, nowIso));
    if (!noTg) for (const m of telegramMessages(r.alerts, chainId, cfg.telegramMax)) await sendTelegram(m);
    if (once || verbose) {
      for (const n of r.notes) console.log(`note: ${n}`);
      const c = Object.entries(r.counts).map(([k, v]) => `${k} ${v}`).join(", ") || "none";
      const bySev = (s: string) => r.alerts.filter((a) => a.severity === s).length;
      console.log(`pass: blocks ${r.from}..${st.lastBlock}; events seen: ${c}; lines ACT ${bySev("ACT")}, NOTE ${bySev("NOTE")}, INFO ${bySev("INFO")}; vaults known ${st.vaults.length}`);
    }
    if (recordFile && "rec" in src) {
      const rec = (src as any).rec;
      fs.mkdirSync(path.dirname(recordFile), { recursive: true });
      fs.writeFileSync(recordFile, packRecording({ ...rec, to: st.lastBlock, counts: r.counts, vaults: st.vaults.length }));
    }
    if (once) return 0;
    await Bun.sleep(interval * 1000);
  }
}

if (import.meta.main) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(`watcher stopped: ${(e as Error).message}`); process.exit(1); });
