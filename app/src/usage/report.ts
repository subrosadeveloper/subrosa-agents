// Usage report (board line 30): pure counting and the owner's six lines. Every number comes from one of three
// sources, and a missing source is said, never guessed: the database (bot_links, epoch_bundles), the logs (relayer
// JSON lines, API access lines) and chain reads (factory, vault and router events). Our own IPs, team wallets and
// team Telegram chats are left out. Nothing here writes, signs or sends.

export type Hex = `0x${string}`;
export type Missing = { missing: string };
export const isMissing = (x: unknown): x is Missing => !!x && typeof x === "object" && "missing" in (x as object);

export interface Exclusions { ownIps: string[]; teamWallets: string[]; teamChats: string[] }

/** Comma or whitespace list from an env value; addresses lower-cased, junk refused. */
export function parseList(v: string | undefined, kind: "ip" | "wallet" | "chat"): string[] {
  const out: string[] = [];
  for (const raw of (v ?? "").split(/[\s,]+/)) {
    const s = raw.trim();
    if (!s) continue;
    if (kind === "wallet" && !/^0x[0-9a-fA-F]{40}$/.test(s)) throw new Error(`bad team wallet in list: ${s.slice(0, 12)}`);
    if (kind === "chat" && !/^-?\d{1,20}$/.test(s)) throw new Error("bad team chat id in list");
    if (kind === "ip" && !/^[0-9a-fA-F.:]{2,45}$/.test(s)) throw new Error("bad own IP in list");
    out.push(kind === "wallet" ? s.toLowerCase() : s);
  }
  return out;
}

const ISO_PREFIX = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s+(.*)$/;

/** Splits an optional `docker logs --timestamps` prefix. ms is null when the line carries no time. */
export function splitTime(line: string): { ms: number | null; rest: string } {
  const m = ISO_PREFIX.exec(line);
  if (m) return { ms: Date.parse(m[1]), rest: m[2] };
  return { ms: null, rest: line };
}

export interface RelayerCounts {
  /** On-chain relayed txs with a receipt, by kind (open, withdraw, revoke, venueAccount). */
  mined: Record<string, number>;
  reverted: number;
  refused: Record<string, number>;
  queued: number;
  lines: number;
  untimed: number;
}

/** Relayer stdout: one JSON object per line (relayer/log.ts keeps event, kind, id, txHash, code; no IP, no owner). */
export function countRelayer(lines: string[], sinceMs: number | null): RelayerCounts {
  const r: RelayerCounts = { mined: {}, reverted: 0, refused: {}, queued: 0, lines: 0, untimed: 0 };
  const seen = new Set<string>();
  for (const line of lines) {
    const { ms, rest } = splitTime(line.trim());
    if (!rest.startsWith("{")) continue;
    let e: { event?: string; kind?: string; id?: string; txHash?: string; code?: string };
    try { e = JSON.parse(rest); } catch { continue; }
    if (typeof e.event !== "string") continue;
    if (ms === null) r.untimed++;
    else if (sinceMs !== null && ms < sinceMs) continue;
    r.lines++;
    const kind = e.kind ?? "other";
    if (e.event === "mined") {
      // one count per request id: a replaced tx logs once more under the same id
      const k = `${e.id ?? e.txHash ?? r.lines}`;
      if (seen.has(k)) continue;
      seen.add(k);
      r.mined[kind] = (r.mined[kind] ?? 0) + 1;
    } else if (e.event === "failed" && e.txHash) r.reverted++;
    else if (e.event === "refused") r.refused[e.code ?? "other"] = (r.refused[e.code ?? "other"] ?? 0) + 1;
    else if (e.event === "queued") r.queued++;
  }
  return r;
}

export interface AccessCounts { requests: number; withIp: number; visitors: number; ownLeftOut: number; untimed: number }

/**
 * API access lines. Two shapes: our own services' `METHOD /path STATUS` (no IP by design) and a JSON proxy line
 * (Caddy: ts, request.client_ip / remote_ip). Visitors are distinct outside IPs, so only proxy lines give them.
 */
export function countAccess(lines: string[], ex: Exclusions, sinceMs: number | null): AccessCounts {
  const own = new Set(ex.ownIps.map((s) => s.toLowerCase()));
  const ips = new Set<string>();
  const c: AccessCounts = { requests: 0, withIp: 0, visitors: 0, ownLeftOut: 0, untimed: 0 };
  for (const line of lines) {
    let { ms, rest } = splitTime(line.trim());
    if (!rest) continue;
    let ip: string | null = null;
    if (rest.startsWith("{")) {
      let j: any;
      try { j = JSON.parse(rest); } catch { continue; }
      if (typeof j.ts === "number") ms = Math.round(j.ts * 1000);
      const v = j.request?.client_ip ?? j.request?.remote_ip;
      if (typeof v === "string" && v) ip = v.toLowerCase();
    } else if (!/^[A-Z]{3,7} \/\S* \d{3}$/.test(rest)) continue;
    if (ms === null) c.untimed++;
    else if (sinceMs !== null && ms < sinceMs) continue;
    if (ip && own.has(ip)) { c.ownLeftOut++; continue; }
    c.requests++;
    if (ip) { c.withIp++; ips.add(ip); }
  }
  c.visitors = ips.size;
  return c;
}

export interface LinkRow { chatId: string; linkId: string; createdAt: number }
export interface DbCounts { chats: number; links: number; teamLeftOut: number; latestEpoch: number | null; latestStatements: number | null }

/** bot_links (Telegram) and epoch_bundles (sealed daily statements: one item per account that got a statement). */
export function countDb(links: LinkRow[], bundles: { epoch: number; count: number }[], ex: Exclusions, sinceMs: number | null): DbCounts {
  const team = new Set(ex.teamChats);
  const chats = new Set<string>();
  let n = 0, left = 0;
  for (const l of links) {
    if (sinceMs !== null && l.createdAt < sinceMs) continue;
    if (team.has(l.chatId)) { left++; continue; }
    chats.add(l.chatId); n++;
  }
  let latest: number | null = null, stmts: number | null = null;
  for (const b of bundles) if (latest === null || b.epoch > latest) latest = b.epoch;
  if (latest !== null) stmts = bundles.filter((b) => b.epoch === latest).reduce((a, b) => a + b.count, 0);
  return { chats: chats.size, links: n, teamLeftOut: left, latestEpoch: latest, latestStatements: stmts };
}

export interface ChainLogs {
  opened: { vault: string; owner: string; block: number }[];
  policies: { vault: string; agent: string; agentUntil: number; block: number; logIndex: number }[];
  revokes: { vault: string; block: number; logIndex: number }[];
  swaps: { vault: string; block: number }[];
  paid: { accountTag: string; block: number }[] | Missing;
}
export interface ChainCounts { vaults: number; owners: number; teamVaults: number; agentsSet: number; agentsLive: number; swaps: number; swapVaults: number; payers: number | Missing }

const ZERO = "0x0000000000000000000000000000000000000000";

export function countChain(l: ChainLogs, ex: Exclusions, nowS: number): ChainCounts {
  const team = new Set(ex.teamWallets);
  const outside = new Set<string>();
  const owners = new Set<string>();
  let teamVaults = 0;
  for (const o of l.opened) {
    const v = o.vault.toLowerCase(), w = o.owner.toLowerCase();
    if (team.has(w)) { teamVaults++; continue; }
    outside.add(v); owners.add(w);
  }
  // Latest event per vault decides whether its agent is live: PolicySet(agent != 0, until > now) not followed by a revoke.
  const last = new Map<string, { live: boolean; at: number }>();
  const set = new Set<string>();
  const at = (b: number, i: number) => b * 1e6 + i;
  for (const p of l.policies) {
    const v = p.vault.toLowerCase();
    if (!outside.has(v)) continue;
    const live = p.agent.toLowerCase() !== ZERO && p.agentUntil > nowS;
    if (p.agent.toLowerCase() !== ZERO) set.add(v);
    const k = at(p.block, p.logIndex);
    if (!last.has(v) || last.get(v)!.at < k) last.set(v, { live, at: k });
  }
  for (const r of l.revokes) {
    const v = r.vault.toLowerCase();
    const k = at(r.block, r.logIndex);
    if (last.has(v) && last.get(v)!.at < k) last.set(v, { live: false, at: k });
  }
  let live = 0;
  for (const s of last.values()) if (s.live) live++;
  const swapVaults = new Set<string>();
  let swaps = 0;
  for (const s of l.swaps) { const v = s.vault.toLowerCase(); if (!outside.has(v)) continue; swaps++; swapVaults.add(v); }
  const payers = isMissing(l.paid) ? l.paid : new Set(l.paid.map((p) => p.accountTag.toLowerCase())).size;
  return { vaults: outside.size, owners: owners.size, teamVaults, agentsSet: set.size, agentsLive: live, swaps, swapVaults: swapVaults.size, payers };
}

export interface Report {
  since: string | null;
  access: AccessCounts | Missing;
  relayer: RelayerCounts | Missing;
  db: DbCounts | Missing;
  chain: ChainCounts | Missing;
}

const why = (m: Missing) => `unknown (${m.missing})`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const KINDS = ["open", "withdraw", "revoke", "venueAccount"];

/** The owner's six lines. Numbers only; a missing source says why. */
export function sixLines(r: Report): string[] {
  const win = r.since ? `since ${r.since}` : "whole record";
  const a = r.access, rl = r.relayer, d = r.db, c = r.chain;
  const l1 = isMissing(a) ? `1. Visitors: ${why(a)}.`
    : a.withIp > 0 ? `1. Visitors: about ${a.visitors} (distinct outside IPs, ${win}), ${a.requests} API requests; our own IPs left out (requests: ${a.ownLeftOut}).`
    : `1. Visitors: unknown (our access logs keep no IP by design); ${a.requests} API requests ${win}.`;
  const tg = isMissing(d) ? why(d) : `${plural(d.chats, "Telegram chat")} linked ${plural(d.links, "account")} (team chats left out: ${d.teamLeftOut})`;
  const own = isMissing(c) ? why(c) : `${plural(c.owners, "outside wallet")} own a vault`;
  const pay = isMissing(c) ? "" : isMissing(c.payers) ? `; paying accounts ${why(c.payers)}` : `; ${plural(c.payers, "paying account")}`;
  const l2 = `2. Users: ${own}; ${tg}${pay}.`;
  const l3 = isMissing(c) ? `3. Vaults: ${why(c)}.` : `3. Vaults: ${c.vaults} opened by outside wallets (team vaults left out: ${c.teamVaults}).`;
  const st = isMissing(d) ? "" : d.latestEpoch === null ? "; no statement posted yet" : `; ${plural(d.latestStatements ?? 0, "sealed statement")} in epoch ${d.latestEpoch}`;
  const l4 = isMissing(c) ? `4. Agents: ${why(c)}${st}.` : `4. Agents: ${c.agentsSet} vaults set an agent, ${c.agentsLive} live now${st}.`;
  const l5 = isMissing(c) ? `5. Trades: ${why(c)}.` : `5. Trades: ${plural(c.swaps, "on-chain swap")} in ${plural(c.swapVaults, "outside vault")}; venue fills are sealed in statements and not counted here.`;
  let l6: string;
  if (isMissing(rl)) l6 = `6. Relayed: ${why(rl)}.`;
  else {
    const total = Object.values(rl.mined).reduce((x, y) => x + y, 0);
    const by = KINDS.concat(Object.keys(rl.mined).filter((k) => !KINDS.includes(k))).filter((k) => rl.mined[k]).map((k) => `${k} ${rl.mined[k]}`).join(", ");
    const ref = Object.entries(rl.refused).sort((x, y) => y[1] - x[1]).map(([k, n]) => `${k} ${n}`).join(", ");
    l6 = `6. Relayed: ${plural(total, "tx", "txs")} mined${by ? ` (${by})` : ""}, ${rl.reverted} reverted; refused ${ref || "none"}.`;
  }
  return [l1, l2, l3, l4, l5, l6];
}
