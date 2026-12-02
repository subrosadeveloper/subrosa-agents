// Launch-day usage report (crypto-usage-report): the parts the six lines leave out. Read-only: eth_chainId,
// eth_blockNumber, eth_getLogs and eth_call (token symbol and decimals), file reads. It never signs or sends, and the
// Telegram text is a draft written to a file, never posted.
// - Outside users: vault owners that are neither team wallets nor team-funded. Team-funded = the funding map's
//   receivers plus anyone who got a listed token straight from a team wallet on chain (one hop). Native gas sends do
//   not leave a log, so the funding map must list every wallet the team sent gas to.
// - Deposits: transfers of a listed token (AgentRegistry AssetSet, ever listed) into an outside vault, not sent by a
//   team or team-funded wallet. Withdrawals: Withdrawn and EthWithdrawn from outside vaults.
// - MCP calls: POST /mcp lines in the Caddy access log (GET /mcp is the landing page); our own IPs left out.
// - Gas runway: per bot wallet from logged balance reads (app/scripts/usage/gas_runway.sh writes the readings file).
import { createPublicClient, formatUnits, http, parseAbi, parseAbiItem, type Address } from "viem";
import { splitTime, type Exclusions, type Missing, isMissing } from "./report";

export const TELEGRAM_MAX = 3800;
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const short = (a: string) => `${a.slice(0, 6)}...${a.slice(-4)}`;
const uniq = (xs: string[]) => [...new Set(xs.map((x) => x.toLowerCase()))];

// ───────────── deploy record and funding map ─────────────
export interface DeployRecord { chainId: number; factory: Address; registry: Address | null; router: Address | null; fromBlock: bigint }

/** app/deployments/<chainId>.json (or the fork's copy): contract addresses and the block each was deployed in. */
export function parseDeployRecord(text: string): DeployRecord {
  let j: any;
  try { j = JSON.parse(text); } catch { throw new Error("deploy record is not JSON"); }
  const a = j?.addresses ?? {}, b = j?.blocks ?? {};
  const pick = (k: string) => (typeof a[k] === "string" && ADDR.test(a[k]) ? (a[k] as Address) : null);
  const factory = pick("AgentVaultFactory");
  if (!factory) throw new Error("no AgentVaultFactory in the deploy record");
  const blocks = ["AgentRegistry", "AgentVaultFactory", "SubscriptionRouter"].map((k) => b[k]).filter((n) => Number.isInteger(n) && n >= 0) as number[];
  return { chainId: Number(j.chainId), factory, registry: pick("AgentRegistry"), router: pick("SubscriptionRouter"), fromBlock: BigInt(blocks.length ? Math.min(...blocks) : 0) };
}

export interface FundingMap { funders: string[]; funded: string[]; skipped: number }

/**
 * Funding map (server-only, never committed): one line per team send, `<from> <to> [note]`. `to` is an address the
 * team funded (gas or tokens); `from` is a team wallet address or a role name. '#' starts a comment.
 */
export function parseFundingMap(text: string): FundingMap {
  const funders: string[] = [], funded: string[] = [];
  let skipped = 0;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/#.*/, "").trim();
    if (!line) continue;
    const [from, to] = line.split(/\s+/);
    if (!to || !ADDR.test(to)) { skipped++; continue; }
    funded.push(to.toLowerCase());
    if (ADDR.test(from)) funders.push(from.toLowerCase());
  }
  return { funders: uniq(funders), funded: uniq(funded), skipped };
}

export interface Transfer { token: string; from: string; to: string; amount: bigint; block: number }

/** Team = team wallets + map funders; team-funded = map receivers + receivers of on-chain team transfers (not vaults). */
export function whoIsTeam(teamWallets: string[], map: FundingMap, teamOut: Transfer[], vaults: Set<string> = new Set()): { team: string[]; teamFunded: string[] } {
  const team = uniq([...teamWallets, ...map.funders]);
  const t = new Set(team);
  const teamFunded = uniq([...map.funded, ...teamOut.map((x) => x.to)]).filter((a) => !t.has(a) && !vaults.has(a));
  return { team, teamFunded };
}

// ───────────── chain reads ─────────────
const ASSET_SET = parseAbiItem("event AssetSet(address indexed token)");
const TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const WITHDRAWN = parseAbiItem("event Withdrawn(address indexed token, address indexed to, uint256 amount)");
const ETH_WITHDRAWN = parseAbiItem("event EthWithdrawn(address indexed to, uint256 amount)");
const ERC20 = parseAbi(["function decimals() view returns (uint8)", "function symbol() view returns (string)"]);

export interface TokenInfo { address: string; symbol: string; decimals: number | null }
export interface Withdrawal { vault: string; token: string; to: string; amount: bigint; block: number }
export interface FlowLogs { tokens: TokenInfo[]; deposits: Transfer[]; withdrawals: Withdrawal[]; teamOut: Transfer[] }

const byPos = <T extends { block: number; pos: number }>(xs: T[]) => xs.sort((a, b) => a.block - b.block || a.pos - b.pos);
const strip = <T extends { pos: number }>(xs: T[]) => xs.map(({ pos: _p, ...rest }) => rest);

export async function readFlows(rpc: string, chainId: number, registry: Address | null, vaults: Address[], team: string[], from: bigint, chunk: bigint, extraTokens: Address[] = []): Promise<FlowLogs> {
  const pub = createPublicClient({ transport: http(rpc) });
  const got = await pub.getChainId();
  if (got !== chainId) throw new Error(`rpc chain id ${got}, want ${chainId}`);
  const head = await pub.getBlockNumber();
  const ranges: [bigint, bigint][] = [];
  for (let a = from; a <= head; a += chunk) ranges.push([a, a + chunk - 1n > head ? head : a + chunk - 1n]);
  const listed: string[] = extraTokens.map((x) => x.toLowerCase());
  if (registry) for (const [a, b] of ranges) for (const l of await pub.getLogs({ address: registry, event: ASSET_SET, fromBlock: a, toBlock: b })) listed.push(l.args.token!.toLowerCase());
  const tokens: TokenInfo[] = [];
  for (const address of uniq(listed)) {
    let decimals: number | null = null, symbol = short(address);
    try { decimals = Number(await pub.readContract({ address: address as Address, abi: ERC20, functionName: "decimals" })); } catch { decimals = null; }
    try { symbol = String(await pub.readContract({ address: address as Address, abi: ERC20, functionName: "symbol" })); } catch { /* keep the short address */ }
    tokens.push({ address, symbol, decimals });
  }
  const out = { deposits: [] as (Transfer & { pos: number })[], withdrawals: [] as (Withdrawal & { pos: number })[], teamOut: [] as (Transfer & { pos: number })[] };
  const tokenAddrs = tokens.map((x) => x.address as Address);
  const tr = (l: any): Transfer & { pos: number } => ({ token: l.address.toLowerCase(), from: l.args.from.toLowerCase(), to: l.args.to.toLowerCase(), amount: l.args.value, block: Number(l.blockNumber), pos: l.logIndex });
  for (let i = 0; i < vaults.length; i += 50) {
    const batch = vaults.slice(i, i + 50);
    for (const [a, b] of ranges) {
      if (tokenAddrs.length) for (const l of await pub.getLogs({ address: tokenAddrs, event: TRANSFER, args: { to: batch }, fromBlock: a, toBlock: b })) out.deposits.push(tr(l));
      for (const l of await pub.getLogs({ address: batch, event: WITHDRAWN, fromBlock: a, toBlock: b }))
        out.withdrawals.push({ vault: l.address.toLowerCase(), token: l.args.token!.toLowerCase(), to: l.args.to!.toLowerCase(), amount: l.args.amount!, block: Number(l.blockNumber), pos: l.logIndex });
      for (const l of await pub.getLogs({ address: batch, event: ETH_WITHDRAWN, fromBlock: a, toBlock: b }))
        out.withdrawals.push({ vault: l.address.toLowerCase(), token: "native", to: l.args.to!.toLowerCase(), amount: l.args.amount!, block: Number(l.blockNumber), pos: l.logIndex });
    }
  }
  const teamAddrs = uniq(team) as Address[];
  for (let i = 0; i < teamAddrs.length && tokenAddrs.length; i += 50) {
    const batch = teamAddrs.slice(i, i + 50);
    for (const [a, b] of ranges) for (const l of await pub.getLogs({ address: tokenAddrs, event: TRANSFER, args: { from: batch }, fromBlock: a, toBlock: b })) out.teamOut.push(tr(l));
  }
  return { tokens, deposits: strip(byPos(out.deposits)), withdrawals: strip(byPos(out.withdrawals)), teamOut: strip(byPos(out.teamOut)) };
}

// ───────────── counting ─────────────
export interface FlowCounts { deposits: number; depositVaults: number; depositors: number; depositIn: Record<string, string>; withdrawals: number; withdrawVaults: number; withdrawnOut: Record<string, string>; leftOut: number }

function addAmount(sums: Map<string, { amount: bigint; decimals: number | null }>, key: string, amount: bigint, decimals: number | null) {
  const s = sums.get(key) ?? { amount: 0n, decimals };
  s.amount += amount; sums.set(key, s);
}
const shown = (sums: Map<string, { amount: bigint; decimals: number | null }>) => {
  const o: Record<string, string> = {};
  for (const [k, v] of sums) o[v.decimals === null ? `${k} (raw units)` : k] = v.decimals === null ? v.amount.toString() : formatUnits(v.amount, v.decimals);
  return o;
};

/** Outside money only: team and team-funded vaults, and team or team-funded senders, are left out (and counted). */
export function countFlows(f: FlowLogs, opened: { vault: string; owner: string }[], team: Set<string>, teamFunded: Set<string>): FlowCounts {
  const owner = new Map(opened.map((o) => [o.vault.toLowerCase(), o.owner.toLowerCase()]));
  const insider = (a: string) => team.has(a) || teamFunded.has(a);
  const tok = new Map(f.tokens.map((x) => [x.address, x]));
  const inSums = new Map<string, { amount: bigint; decimals: number | null }>(), outSums = new Map<string, { amount: bigint; decimals: number | null }>();
  const dv = new Set<string>(), who = new Set<string>(), wv = new Set<string>();
  let deposits = 0, withdrawals = 0, leftOut = 0;
  for (const d of f.deposits) {
    const o = owner.get(d.to);
    if (o === undefined) continue;
    if (insider(o) || insider(d.from)) { leftOut++; continue; }
    deposits++; dv.add(d.to); who.add(d.from);
    const t = tok.get(d.token);
    addAmount(inSums, t?.symbol ?? short(d.token), d.amount, t ? t.decimals : null);
  }
  for (const w of f.withdrawals) {
    const o = owner.get(w.vault);
    if (o === undefined) continue;
    if (insider(o)) { leftOut++; continue; }
    withdrawals++; wv.add(w.vault);
    if (w.token === "native") addAmount(outSums, "HYPE", w.amount, 18);
    else { const t = tok.get(w.token); addAmount(outSums, t?.symbol ?? short(w.token), w.amount, t ? t.decimals : null); }
  }
  return { deposits, depositVaults: dv.size, depositors: who.size, depositIn: shown(inSums), withdrawals, withdrawVaults: wv.size, withdrawnOut: shown(outSums), leftOut };
}

export interface McpCounts { calls: number; callers: number; ok: number; refused: number; pageViews: number; ownLeftOut: number }

/** Caddy JSON access lines for the MCP host: POST /mcp is a call, GET /mcp the landing page. */
export function countMcp(lines: string[], ex: Exclusions, sinceMs: number | null): McpCounts {
  const own = new Set(ex.ownIps.map((s) => s.toLowerCase()));
  const callers = new Set<string>();
  const c: McpCounts = { calls: 0, callers: 0, ok: 0, refused: 0, pageViews: 0, ownLeftOut: 0 };
  for (const line of lines) {
    let { ms, rest } = splitTime(line.trim());
    if (!rest.startsWith("{")) continue;
    let j: any;
    try { j = JSON.parse(rest); } catch { continue; }
    if (typeof j.ts === "number") ms = Math.round(j.ts * 1000);
    const uri = String(j.request?.uri ?? "").split("?")[0];
    if (uri !== "/mcp" && !uri.startsWith("/mcp/")) continue;
    if (sinceMs !== null && ms !== null && ms < sinceMs) continue;
    const ip = String(j.request?.client_ip ?? j.request?.remote_ip ?? "").toLowerCase();
    if (ip && own.has(ip)) { c.ownLeftOut++; continue; }
    const method = String(j.request?.method ?? "");
    if (method === "POST") {
      c.calls++; if (ip) callers.add(ip);
      if (Number(j.status) >= 400) c.refused++; else c.ok++;
    } else if (method === "GET") c.pageViews++;
  }
  c.callers = callers.size;
  return c;
}

// ───────────── gas runway from logged balance reads ─────────────
export interface WalletLine { role: string; address: string; plan: number | null }
export interface Reading { t: number; address: string; eth: number; nonce: number }
export interface WalletRunway { role: string; address: string; hype: number | null; burnPerDay: number | null; days: number | null; kind: string; basis: string; low: boolean; readAt?: number | null }

/** Wallets file (same as gas_runway.sh's USAGE_WALLETS_FILE): `<role> 0x<address> [planned HYPE per day]`. */
export function parseWallets(text: string): WalletLine[] {
  const out: WalletLine[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.replace(/#.*/, "").trim();
    if (!line) continue;
    const [role, address, plan] = line.split(/\s+/);
    if (!/^[a-z0-9-]+$/.test(role ?? "") || !ADDR.test(address ?? "")) continue;
    const p = plan !== undefined && /^\d+(\.\d+)?$/.test(plan) ? Number(plan) : null;
    out.push({ role, address: address.toLowerCase(), plan: p });
  }
  return out;
}

/** Readings file written by gas_runway.sh: `<unix time>\t<address>\t<HYPE>\t<nonce>` per line. */
export function parseReadings(text: string): Reading[] {
  const out: Reading[] = [];
  for (const raw of text.split("\n")) {
    const [t, a, e, n] = raw.trim().split("\t");
    if (!/^\d+$/.test(t ?? "") || !ADDR.test(a ?? "") || !/^\d+(\.\d+)?$/.test(e ?? "")) continue;
    out.push({ t: Number(t), address: a.toLowerCase(), eth: Number(e), nonce: Number(n ?? 0) });
  }
  return out;
}

/** Burn per day from the newest reading and the newest one at least minHours older; else the planned figure, said. */
export function runway(wallets: WalletLine[], readings: Reading[], nowS: number, minHours: number, lowDays: number): WalletRunway[] {
  return wallets.map((w) => {
    const rs = readings.filter((r) => r.address === w.address).sort((a, b) => a.t - b.t);
    const base = { role: w.role, address: w.address };
    if (!rs.length) return { ...base, hype: null, burnPerDay: null, days: null, kind: "no-reading", basis: "no balance reading logged yet (run gas_runway.sh)", low: false, readAt: null };
    const last = rs[rs.length - 1];
    const age = ((nowS - last.t) / 3600).toFixed(1);
    const prev = [...rs].reverse().find((r) => r.t <= last.t - minHours * 3600);
    let burn: number | null = null, days: number | null = null, kind = "one-reading", basis = `one reading only (${age} h old)`;
    if (prev) {
      const span = (last.t - prev.t) / 86_400, hours = (span * 24).toFixed(1), tx = Math.max(0, last.nonce - prev.nonce);
      if (last.eth > prev.eth) { kind = "topped-up"; basis = `topped up within the last ${hours} h; the next reading measures`; }
      else if (last.eth === prev.eth) { burn = 0; kind = "measured"; basis = `no spend over ${hours} h`; }
      else { burn = (prev.eth - last.eth) / span; days = last.eth / burn; kind = "measured"; basis = `measured over ${hours} h, ${tx} tx`; }
    }
    if (kind !== "measured" && w.plan !== null && w.plan > 0) { burn = w.plan; days = last.eth / w.plan; basis = `planned (${basis})`; kind = "planned"; }
    return { ...base, hype: last.eth, burnPerDay: burn, days, kind, basis, low: days !== null && days < lowDays, readAt: last.t };
  });
}

// ───────────── rendering ─────────────
const ZONE_ABBR: Record<string, string> = { "Europe/Moscow": "MSK" };
function inZone(d: Date, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: false, timeZoneName: "short" })
    .formatToParts(d).map((x) => [x.type, x.value]));
  const h = Number(p.hour) % 24;
  return { day: `${p.weekday} ${p.month} ${p.day}`, h, m: p.minute, name: ZONE_ABBR[tz] ?? p.timeZoneName };
}

/**
 * A time for the team: UTC first, then the team's zone and the owner's, DST from the platform's tz data
 * (crypto-launch-day#1). Same text as release.py zones(): "15:00 UTC Tue Dec 1 (18:00 MSK, 10:00 AM EST Tue Dec 1)".
 */
export function zones(iso: string | Date, teamTz = "Europe/Moscow", ownerTz = "America/New_York"): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  const u = inZone(d, "UTC"), t = inZone(d, teamTz), o = inZone(d, ownerTz);
  const hh = (x: number) => String(x).padStart(2, "0");
  return `${hh(u.h)}:${u.m} UTC ${u.day} (${hh(t.h)}:${t.m} ${t.name}, ${o.h % 12 || 12}:${o.m} ${o.h < 12 ? "AM" : "PM"} ${o.name} ${o.day})`;
}
export interface LaunchReport {
  title: string; window: string; now: string; chain: string; leftOut: string; six: string[];
  users: number | Missing; vaultsOpened: number | Missing; agentsApproved: number | Missing;
  flows: FlowCounts | Missing; mcp: McpCounts | Missing; site: { visitors: number; source: string } | Missing;
  runway: WalletRunway[] | Missing; notes: string[];
}

const why = (m: Missing) => `unknown (${m.missing})`;
const amounts = (o: Record<string, string>) => { const e = Object.entries(o); return e.length ? ` (${e.map(([k, v]) => `${k} ${v}`).join(", ")})` : ""; };
const num = (x: number | Missing) => (isMissing(x) ? why(x) : String(x));

export function depositLine(f: FlowCounts | Missing): string {
  return isMissing(f) ? `Deposits: ${why(f)}.` : `Deposits: ${f.deposits} into ${plural(f.depositVaults, "vault")} from ${plural(f.depositors, "wallet")}${amounts(f.depositIn)}; team and team-funded left out: ${f.leftOut}.`;
}
export function withdrawLine(f: FlowCounts | Missing): string {
  return isMissing(f) ? `Withdrawals: ${why(f)}.` : `Withdrawals: ${f.withdrawals} from ${plural(f.withdrawVaults, "vault")}${amounts(f.withdrawnOut)}.`;
}
export function mcpLine(m: McpCounts | Missing): string {
  return isMissing(m) ? `MCP: ${why(m)}.` : `MCP: ${plural(m.calls, "call")} from about ${plural(m.callers, "caller")} (ok ${m.ok}, refused ${m.refused}), landing page views ${m.pageViews}; our own IPs left out (${m.ownLeftOut}).`;
}
export function siteLine(s: LaunchReport["site"]): string {
  return isMissing(s) ? `Site visitors: ${why(s)}.` : `Site visitors: about ${s.visitors} (${s.source}).`;
}
/** Runway in days for people: one decimal, and anything past 999 days is just ">999" (a near-free gas price). */
export const dayText = (d: number) => (d > 999 ? ">999" : d.toFixed(1));
const days = (w: WalletRunway) => (w.days === null ? (w.hype === null ? "no reading" : `${w.hype.toFixed(4)} HYPE, runway unknown (${w.kind})`) : `${dayText(w.days)} days${w.low ? " (LOW)" : ""}`);
export function runwayLine(r: WalletRunway[] | Missing): string {
  return isMissing(r) ? `Gas runway: ${why(r)}.` : `Gas runway: ${r.map((w) => `${w.role} ${days(w)}`).join("; ")}.`;
}

export function renderMarkdown(r: LaunchReport): string {
  const f = r.flows;
  const L: string[] = [`# ${r.title}`, "", `Window: ${r.window}, read ${r.now}. Chain: ${r.chain}.`, `Left out: ${r.leftOut}.`, "", "## The six lines", ...r.six, "", "## On chain"];
  L.push(`- Outside users (on chain, not team-funded): ${num(r.users)}`);
  L.push(`- Vaults opened by outside users: ${num(r.vaultsOpened)}`);
  L.push(`- Agent approvals (outside vaults that set an agent): ${num(r.agentsApproved)}`);
  L.push(`- ${depositLine(f).replace(/; team and team-funded left out: \d+\.$/, "").replace(/\.$/, "")}`);
  L.push(`- ${withdrawLine(f).replace(/\.$/, "")}`);
  if (!isMissing(f)) L.push(`- Team and team-funded flows left out: ${f.leftOut}`);
  L.push("", "## Off chain");
  const m = r.mcp;
  L.push(isMissing(m) ? `- MCP calls: ${why(m)}` : `- MCP calls: ${m.calls} from about ${plural(m.callers, "caller")} (ok ${m.ok}, refused ${m.refused}); landing page views ${m.pageViews}; own IPs left out ${m.ownLeftOut}`);
  L.push(`- ${siteLine(r.site).replace(/\.$/, "")}`);
  L.push("", "## Gas runway (logged balance reads)");
  if (isMissing(r.runway)) L.push(`Gas runway: ${why(r.runway)}.`);
  else {
    L.push("| Wallet | Address | HYPE | Burn per day | Days | Basis |", "|---|---|---|---|---|---|");
    for (const w of r.runway) L.push(`| ${w.role} | ${short(w.address)} | ${w.hype === null ? "?" : w.hype.toFixed(6)} | ${w.burnPerDay === null ? "-" : w.burnPerDay.toFixed(6)} | ${w.days === null ? "-" : `${dayText(w.days)}${w.low ? " LOW" : ""}`} | ${w.basis} |`);
    if (r.runway.some((w) => w.low)) L.push("", "A LOW wallet needs a top-up by the owner (the team never sends funds); give the owner the exact command and amount.");
  }
  if (r.notes.length) L.push("", "## Notes", ...r.notes.map((n) => `- ${n}`));
  L.push("", "Draft only: nothing in this report was sent or posted. Every number is from chain reads, access logs or logged balance reads; a missing source is said, never guessed.");
  return L.join("\n") + "\n";
}

export function renderTelegram(r: LaunchReport): string {
  const f = r.flows;
  const L: string[] = [`${r.title}, ${r.window} (read ${r.now}). Draft, not sent.`];
  L.push(`Outside users: ${num(r.users)} (on chain, not team-funded)`);
  L.push(`Vaults opened: ${num(r.vaultsOpened)}`);
  L.push(isMissing(f) ? `Deposits: ${why(f)}` : `Deposits: ${f.deposits}${amounts(f.depositIn)}`);
  L.push(isMissing(f) ? `Withdrawals: ${why(f)}` : `Withdrawals: ${f.withdrawals}${amounts(f.withdrawnOut)}`);
  L.push(`Agent approvals: ${num(r.agentsApproved)}`);
  const m = r.mcp;
  L.push(isMissing(m) ? `MCP calls: ${why(m)}` : `MCP calls: ${m.calls} from about ${m.callers} (refused ${m.refused})`);
  L.push(siteLine(r.site).replace(/\.$/, ""));
  L.push(isMissing(r.runway) ? `Gas: ${why(r.runway)}` : `Gas: ${r.runway.map((w) => `${w.role} ${days(w)}`).join("; ")}`);
  L.push(`Left out: ${r.leftOut}.`);
  for (const n of r.notes) L.push(n);
  let text = L.join("\n");
  if (text.length > TELEGRAM_MAX) {
    const suffix = "(cut to fit Telegram; the full report is in the markdown)";
    let cut = text.slice(0, TELEGRAM_MAX - suffix.length - 1);
    const nl = cut.lastIndexOf("\n");
    if (nl > 0) cut = cut.slice(0, nl);
    text = `${cut}\n${suffix}`;
  }
  return text;
}
