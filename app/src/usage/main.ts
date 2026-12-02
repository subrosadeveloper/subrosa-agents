// Server-side usage report (board line 30). Read-only: SELECTs inside a READ ONLY transaction, log file reads and
// eth_getLogs. It never signs or sends. Run through app/scripts/usage/usage_report.sh.
//   bun src/bin/usage.ts [--since ISO_UTC] [--relayer-log FILE]... [--access-log FILE]... [--from-block N]
// Env (lists are comma separated; keep the values in the server's env file, never in the repo):
//   USAGE_OWN_IPS       our own IPs, left out of visitors
//   USAGE_TEAM_WALLETS  team wallets (deployer, signers, ops, test users), left out of vaults, agents and trades
//   USAGE_TEAM_CHATS    team Telegram chat ids, left out of users
//   USAGE_DATABASE_URL  postgres:// url of the database that holds bot_links and epoch_bundles (else: unknown)
//   USAGE_RPC_URL, USAGE_CHAIN_ID  chain reads (else: unknown; chain id defaults to Elysium testnet 99801); USAGE_FACTORY / USAGE_ROUTER override contracts.json
//   USAGE_LOG_CHUNK     blocks per eth_getLogs call (default 10000)
//   USAGE_READINGS, USAGE_MIN_HOURS, USAGE_LOW_DAYS  gas readings file (default ~/.subrosa/usage/gas-readings-<chain>.tsv),
//                       hours between the two readings a burn rate needs (1), days under which a wallet is LOW (10)
// Launch-day flags (src/usage/launch.ts): --deployments FILE (the deploy record: factory, registry, router, first block),
//   --funding-map FILE (team sends, "<from> <to> [note]"), --mcp-log FILE..., --wallets FILE (bot wallets for gas runway),
//   USAGE_TEAM_TZ / USAGE_OWNER_TZ set the drafts' second and third zones (Europe/Moscow, America/New_York).
//   --readings FILE, --md FILE and --telegram FILE (drafts; src/bin/usage.ts saves them through drafts.ts; nothing is sent).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import postgres from "postgres";
import { createPublicClient, http, parseAbiItem, type Address } from "viem";
import { ELYSIUM_CHAIN_ID } from "../../../sdk/src/vault";
import {
  countFlows, countMcp, depositLine, mcpLine, parseDeployRecord, parseFundingMap, parseReadings, parseWallets, readFlows, renderMarkdown,
  renderTelegram, runway, runwayLine, siteLine, whoIsTeam, withdrawLine, zones, type FlowCounts, type FundingMap, type LaunchReport, type McpCounts, type WalletRunway,
} from "./launch";
import { countAccess, countChain, countDb, countRelayer, isMissing, parseList, sixLines, type ChainLogs, type Exclusions, type Missing, type Report } from "./report";

const VAULT_OPENED = parseAbiItem("event VaultOpened(address indexed vault, address indexed owner, bytes32 salt)");
const POLICY_SET = parseAbiItem("event PolicySet(address indexed agent, uint64 agentUntil, uint64 dayCapUsd6, uint64 maxTradeUsd6, uint16 slipBps)");
const REVOKED = parseAbiItem("event AgentRevoked()");
const SWAPPED = parseAbiItem("event Swapped(address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut)");
const PAID = parseAbiItem("event Paid(bytes32 indexed accountTag, uint8 planId, uint8 periods, uint64 paidUntil, uint256 amount)");

export function readLines(files: string[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    const buf = fs.readFileSync(f);
    const txt = f.endsWith(".gz") ? zlib.gunzipSync(buf).toString("utf8") : buf.toString("utf8");
    for (const l of txt.split("\n")) if (l.trim()) out.push(l);
  }
  return out;
}

export async function readDb(url: string) {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    return await sql.begin("read only", async (tx) => {
      const [t] = await tx`select to_regclass('bot_links') as links, to_regclass('epoch_bundles') as bundles`;
      const links = t.links ? (await tx`select chat_id::text as chat_id, link_id, created_at from bot_links`).map((r: any) => ({ chatId: String(r.chat_id), linkId: String(r.link_id), createdAt: Number(r.created_at) })) : [];
      const bundles = t.bundles ? (await tx`select epoch, (json::jsonb->>'count')::int as count from epoch_bundles`).map((r: any) => ({ epoch: Number(r.epoch), count: Number(r.count) })) : [];
      return { links, bundles, note: !t.links || !t.bundles ? `missing table ${!t.links ? "bot_links" : "epoch_bundles"}` : "" };
    });
  } finally { await sql.end({ timeout: 2 }); }
}

export async function readChain(rpc: string, chainId: number, factory: Address, router: Address | null, from: bigint, chunk: bigint): Promise<ChainLogs> {
  const pub = createPublicClient({ transport: http(rpc) });
  const got = await pub.getChainId();
  if (got !== chainId) throw new Error(`rpc chain id ${got}, want ${chainId}`);
  const to = await pub.getBlockNumber();
  const ranges: [bigint, bigint][] = [];
  for (let a = from; a <= to; a += chunk) ranges.push([a, a + chunk - 1n > to ? to : a + chunk - 1n]);
  const opened: ChainLogs["opened"] = [];
  for (const [a, b] of ranges) for (const l of await pub.getLogs({ address: factory, event: VAULT_OPENED, fromBlock: a, toBlock: b }))
    opened.push({ vault: l.args.vault!, owner: l.args.owner!, block: Number(l.blockNumber) });
  const vaults = opened.map((o) => o.vault as Address);
  const out: ChainLogs = { opened, policies: [], revokes: [], swaps: [], paid: [] };
  for (let i = 0; i < vaults.length; i += 50) {
    const address = vaults.slice(i, i + 50);
    for (const [a, b] of ranges) {
      for (const l of await pub.getLogs({ address, event: POLICY_SET, fromBlock: a, toBlock: b }))
        out.policies.push({ vault: l.address, agent: l.args.agent!, agentUntil: Number(l.args.agentUntil!), block: Number(l.blockNumber), logIndex: l.logIndex });
      for (const l of await pub.getLogs({ address, event: REVOKED, fromBlock: a, toBlock: b }))
        out.revokes.push({ vault: l.address, block: Number(l.blockNumber), logIndex: l.logIndex });
      for (const l of await pub.getLogs({ address, event: SWAPPED, fromBlock: a, toBlock: b }))
        out.swaps.push({ vault: l.address, block: Number(l.blockNumber) });
    }
  }
  if (!router) out.paid = { missing: "no SubscriptionRouter for this chain" };
  else {
    const paid: { accountTag: string; block: number }[] = [];
    for (const [a, b] of ranges) for (const l of await pub.getLogs({ address: router, event: PAID, fromBlock: a, toBlock: b }))
      paid.push({ accountTag: l.args.accountTag!, block: Number(l.blockNumber) });
    out.paid = paid;
  }
  return out;
}

function args(argv: string[]) {
  const o = { since: null as string | null, relayer: [] as string[], access: [] as string[], fromBlock: null as string | null,
    deployments: null as string | null, fundingMap: null as string | null, mcp: [] as string[], wallets: null as string | null,
    readings: null as string | null, md: null as string | null, telegram: null as string | null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = argv[i + 1];
    if (v === undefined && k !== "--help") throw new Error(`${k} needs a value`);
    if (k === "--since") { o.since = v; i++; }
    else if (k === "--relayer-log") { o.relayer.push(v); i++; }
    else if (k === "--access-log") { o.access.push(v); i++; }
    else if (k === "--from-block") { o.fromBlock = v; i++; }
    else if (k === "--deployments") { o.deployments = v; i++; }
    else if (k === "--funding-map") { o.fundingMap = v; i++; }
    else if (k === "--mcp-log") { o.mcp.push(v); i++; }
    else if (k === "--wallets") { o.wallets = v; i++; }
    else if (k === "--readings") { o.readings = v; i++; }
    else if (k === "--md") { o.md = v; i++; }
    else if (k === "--telegram") { o.telegram = v; i++; }
    else throw new Error(`unknown option ${k}`);
  }
  if (o.since !== null && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/.test(o.since) || Number.isNaN(Date.parse(o.since)))) throw new Error("--since must be ISO UTC, e.g. 2026-11-12T00:00:00Z");
  if (o.fromBlock !== null && !/^\d+$/.test(o.fromBlock)) throw new Error("--from-block must be a block number");
  return o;
}

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0].replace(/postgres(ql)?:\/\/\S+/g, "<db url>").slice(0, 120);

/** The report lines plus the markdown and Telegram drafts (--md, --telegram) for the caller to save; nothing is sent. */
export async function run(argv: string[], env: Record<string, string | undefined>): Promise<{ lines: string[]; drafts: { file: string; text: string }[] }> {
  const o = args(argv);
  const sinceMs = o.since ? Date.parse(o.since) : null;
  const ex: Exclusions = { ownIps: parseList(env.USAGE_OWN_IPS, "ip"), teamWallets: parseList(env.USAGE_TEAM_WALLETS, "wallet"), teamChats: parseList(env.USAGE_TEAM_CHATS, "chat") };
  const r: Report = { since: o.since, access: { missing: "no --access-log given" }, relayer: { missing: "no --relayer-log given" }, db: { missing: "USAGE_DATABASE_URL not set" }, chain: { missing: "USAGE_RPC_URL not set" } };
  const notes: string[] = [];
  if (o.access.length) { try { r.access = countAccess(readLines(o.access), ex, sinceMs); } catch (e) { r.access = { missing: `access log unreadable: ${errText(e)}` }; } }
  if (o.relayer.length) {
    try {
      const c = countRelayer(readLines(o.relayer), sinceMs);
      if (sinceMs !== null && c.untimed) notes.push(`NOTE: ${c.untimed} relayer lines carry no time and were counted whole (save logs with docker logs --timestamps).`);
      r.relayer = c;
    } catch (e) { r.relayer = { missing: `relayer log unreadable: ${errText(e)}` }; }
  }
  if (env.USAGE_DATABASE_URL) {
    try {
      const d = await readDb(env.USAGE_DATABASE_URL);
      if (d.note) notes.push(`NOTE: ${d.note} (counted as empty).`);
      r.db = countDb(d.links, d.bundles, ex, sinceMs);
    } catch (e) { r.db = { missing: `database read failed: ${errText(e)}` }; }
  }
  // Funding map: team funders join the team wallets; its receivers (and receivers of on-chain team transfers) are team-funded
  let map: FundingMap = { funders: [], funded: [], skipped: 0 };
  if (o.fundingMap) {
    map = parseFundingMap(fs.readFileSync(o.fundingMap, "utf8"));
    if (map.skipped) notes.push(`NOTE: ${map.skipped} funding map lines skipped (want "<from> <to-address> [note]").`);
  }
  let who = whoIsTeam(ex.teamWallets, map, []);
  let flows: FlowCounts | Missing = { missing: "USAGE_RPC_URL not set" };
  let chainId = Number(env.USAGE_CHAIN_ID ?? String(ELYSIUM_CHAIN_ID.testnet));
  let chainName = `chain ${chainId}`;
  if (env.USAGE_RPC_URL) {
    let factory: Address | undefined, router: Address | null = null, registry: Address | null = null, from = 0n;
    if (o.deployments) {
      const rec = parseDeployRecord(fs.readFileSync(o.deployments, "utf8"));
      chainId = Number(env.USAGE_CHAIN_ID ?? rec.chainId);
      factory = rec.factory; router = rec.router; registry = rec.registry; from = BigInt(o.fromBlock ?? rec.fromBlock);
    } else {
      let gen: any = {};
      try { gen = JSON.parse(fs.readFileSync(new URL("../generated/contracts.json", import.meta.url), "utf8"))[String(chainId)] ?? {}; } catch { gen = {}; }
      factory = (env.USAGE_FACTORY ?? gen.addresses?.AgentVaultFactory) as Address | undefined;
      router = (env.USAGE_ROUTER ?? gen.addresses?.SubscriptionRouter ?? null) as Address | null;
      registry = (env.USAGE_REGISTRY ?? gen.addresses?.AgentRegistry ?? null) as Address | null;
      from = BigInt(o.fromBlock ?? gen.blocks?.AgentVaultFactory ?? 0);
    }
    chainName = `chain ${chainId}`;
    if (!factory) { r.chain = { missing: `no AgentVaultFactory for chain ${chainId} in contracts.json` }; flows = r.chain; }
    else {
      const chunk = BigInt(env.USAGE_LOG_CHUNK ?? "10000");
      try {
        const logs = await readChain(env.USAGE_RPC_URL, chainId, factory, router, from, chunk);
        if (o.since) notes.push(`NOTE: chain counts run from block ${from} (the deploy record or --from-block), not from --since.`);
        const vaults = logs.opened.map((v) => v.vault as Address);
        try {
          const f = await readFlows(env.USAGE_RPC_URL, chainId, registry, vaults, who.team, from, chunk);
          who = whoIsTeam(ex.teamWallets, map, f.teamOut, new Set(vaults.map((v) => v.toLowerCase())));
          flows = f.tokens.length ? countFlows(f, logs.opened, new Set(who.team), new Set(who.teamFunded)) : { missing: "no listed token found (no AgentRegistry AssetSet event)" };
        } catch (e) { flows = { missing: `flow read failed: ${errText(e)}` }; }
        r.chain = countChain(logs, { ...ex, teamWallets: [...who.team, ...who.teamFunded] }, Math.floor(Date.now() / 1000));
      } catch (e) { r.chain = { missing: `chain read failed: ${errText(e)}` } as Missing; flows = r.chain; }
    }
  }
  let mcp: McpCounts | Missing = { missing: "no --mcp-log given; the box's MCP log is read after launch" };
  if (o.mcp.length) { try { mcp = countMcp(readLines(o.mcp), ex, sinceMs); } catch (e) { mcp = { missing: `MCP log unreadable: ${errText(e)}` }; } }
  const site: LaunchReport["site"] = { missing: "no site analytics source wired yet; the API visitors in line 1 are the site's app users" };
  let gas: WalletRunway[] | Missing = { missing: "no --wallets file given" };
  if (o.wallets) {
    try {
      const wallets = parseWallets(fs.readFileSync(o.wallets, "utf8"));
      const file = o.readings ?? env.USAGE_READINGS ?? path.join(os.homedir(), ".subrosa", "usage", `gas-readings-${chainId}.tsv`);
      const readings = fs.existsSync(file) ? parseReadings(fs.readFileSync(file, "utf8")) : [];
      if (!fs.existsSync(file)) notes.push("NOTE: no gas readings file yet; run app/scripts/usage/gas_runway.sh to log balances.");
      gas = wallets.length ? runway(wallets, readings, Math.floor(Date.now() / 1000), Number(env.USAGE_MIN_HOURS ?? "1"), Number(env.USAGE_LOW_DAYS ?? "10")) : { missing: "the wallets file lists no wallet" };
    } catch (e) { gas = { missing: `wallets or readings unreadable: ${errText(e)}` }; }
  }
  const now = `${new Date().toISOString().slice(0, 16)}Z`;
  const leftOut = `${ex.ownIps.length} own IPs, ${who.team.length} team wallets, ${ex.teamChats.length} team chats`;
  const head = `== Usage ${o.since ? `since ${o.since}` : "(whole record)"}, now ${now}. Left out: ${leftOut}. Team-funded left out: ${who.teamFunded.length}.`;
  const six = sixLines(r);
  const more = [depositLine(flows), withdrawLine(flows), mcpLine(mcp), siteLine(site), runwayLine(gas)];
  const drafts: { file: string; text: string }[] = [];
  if (o.md || o.telegram) {
    const c = r.chain;
    const rep: LaunchReport = {
      title: "Subrosa usage", window: o.since ? `since ${zones(o.since, env.USAGE_TEAM_TZ, env.USAGE_OWNER_TZ)}` : "whole record",
      now: zones(new Date(), env.USAGE_TEAM_TZ, env.USAGE_OWNER_TZ), chain: chainName, leftOut: `${leftOut}, ${who.teamFunded.length} team-funded wallets`, six,
      users: isMissing(c) ? c : c.owners, vaultsOpened: isMissing(c) ? c : c.vaults, agentsApproved: isMissing(c) ? c : c.agentsSet,
      flows, mcp, site, runway: gas, notes: [...notes],
    };
    if (o.md) drafts.push({ file: o.md, text: renderMarkdown(rep) });
    if (o.telegram) drafts.push({ file: o.telegram, text: renderTelegram(rep) });
  }
  return { lines: [head, ...notes, ...more, ...six], drafts };
}

/** The report lines only (the drafts, if asked for, come from run). */
export async function main(argv: string[], env: Record<string, string | undefined>): Promise<string[]> {
  return (await run(argv, env)).lines;
}

