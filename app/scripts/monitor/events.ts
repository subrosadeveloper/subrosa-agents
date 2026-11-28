// What the watcher listens for, how each log is decoded, and the one plain line it becomes. Pure: no network, no
// clock, no file access, so the tests can feed it recorded logs. The watcher never signs, sends or pauses anything.
import { keccak256 } from "./keccak.ts";

export type Severity = "ACT" | "NOTE" | "INFO";
export interface Alert { key: string; severity: Severity; text: string }

type Ty = "address" | "bytes32" | "uint" | "bool";
interface Param { name: string; ty: Ty; indexed?: boolean }
interface EventDef { name: string; sig: string; params: Param[]; topic: string; scope: Scope }
export type Scope = "owned" | "registry" | "router" | "board" | "factory" | "vault" | "safe";

const P = (name: string, ty: Ty, indexed = false): Param => ({ name, ty, indexed });
function ev(scope: Scope, name: string, params: Param[], solTypes: string[]): EventDef {
  const sig = `${name}(${solTypes.join(",")})`;
  return { name, sig, params, topic: keccak256(sig), scope };
}

// Signatures copied from contracts/src (Owned2Step, AgentRegistry, SubscriptionRouter, ReceiptBoard,
// AgentVaultFactory, AgentVault). A test checks every one is still declared there.
export const EVENTS: EventDef[] = [
  ev("owned", "OwnershipTransferStarted", [P("previousOwner", "address", true), P("newOwner", "address", true)], ["address", "address"]),
  ev("owned", "OwnershipTransferred", [P("previousOwner", "address", true), P("newOwner", "address", true)], ["address", "address"]),
  ev("registry", "AssetQueued", [P("token", "address", true), P("eta", "uint")], ["address", "uint64"]),
  ev("registry", "AssetSet", [P("token", "address", true)], ["address"]),
  ev("registry", "AssetDelisted", [P("token", "address", true)], ["address"]),
  ev("registry", "AdapterQueued", [P("adapter", "address", true), P("eta", "uint")], ["address", "uint64"]),
  ev("registry", "AdapterSet", [P("adapter", "address", true), P("on", "bool")], ["address", "bool"]),
  ev("registry", "DelayQueued", [P("delay", "uint"), P("eta", "uint")], ["uint64", "uint64"]),
  ev("registry", "DelaySet", [P("delay", "uint")], ["uint64"]),
  ev("registry", "DelayCancelled", [P("delay", "uint")], ["uint64"]),
  ev("router", "PlanQueued", [P("id", "uint", true), P("priceUsd6", "uint"), P("periodSecs", "uint"), P("eta", "uint")], ["uint8", "uint96", "uint32", "uint64"]),
  ev("router", "PlanSet", [P("id", "uint", true), P("priceUsd6", "uint"), P("periodSecs", "uint"), P("active", "bool")], ["uint8", "uint96", "uint32", "bool"]),
  ev("router", "PlanCancelled", [P("id", "uint", true)], ["uint8"]),
  ev("router", "PayeesQueued", [P("ops", "address"), P("treasury", "address"), P("perks", "address"), P("burn", "address"), P("eta", "uint")], ["address", "address", "address", "address", "uint64"]),
  ev("router", "PayeesSet", [P("ops", "address"), P("treasury", "address"), P("perks", "address"), P("burn", "address")], ["address", "address", "address", "address"]),
  ev("router", "PayeesCancelled", [], []),
  ev("router", "Paid", [P("accountTag", "bytes32", true), P("planId", "uint"), P("periods", "uint"), P("paidUntil", "uint"), P("amount", "uint")], ["bytes32", "uint8", "uint8", "uint64", "uint256"]),
  ev("board", "BookOpened", [P("id", "bytes32", true), P("admin", "address"), P("reporter", "address"), P("attestation", "bytes32"), P("rotationDelay", "uint")], ["bytes32", "address", "address", "bytes32", "uint64"]),
  ev("board", "RotationQueued", [P("id", "bytes32", true), P("reporter", "address"), P("attestation", "bytes32"), P("eta", "uint")], ["bytes32", "address", "bytes32", "uint64"]),
  ev("board", "ReporterRotated", [P("id", "bytes32", true), P("reporter", "address"), P("attestation", "bytes32")], ["bytes32", "address", "bytes32"]),
  ev("board", "RootPosted", [P("id", "bytes32", true), P("epoch", "uint", true), P("root", "bytes32"), P("dataHash", "bytes32"), P("leaves", "uint")], ["bytes32", "uint64", "bytes32", "bytes32", "uint32"]),
  ev("factory", "VaultOpened", [P("vault", "address", true), P("owner", "address", true), P("salt", "bytes32")], ["address", "address", "bytes32"]),
  ev("vault", "PolicySet", [P("agent", "address", true), P("agentUntil", "uint"), P("dayCapUsd6", "uint"), P("maxTradeUsd6", "uint"), P("slipBps", "uint")], ["address", "uint64", "uint64", "uint64", "uint16"]),
  ev("vault", "AgentRevoked", [], []),
  ev("vault", "Swapped", [P("tokenIn", "address", true), P("tokenOut", "address", true), P("amountIn", "uint"), P("amountOut", "uint")], ["address", "address", "uint256", "uint256"]),
  ev("vault", "HyperCoreAccountBound", [P("hlAccount", "address", true), P("registrar", "address", true)], ["address", "address"]),
  ev("vault", "Withdrawn", [P("token", "address", true), P("to", "address", true), P("amount", "uint")], ["address", "address", "uint256"]),
  // The owner Safe (Safe 1.4.1, not in contracts/src; indexed as in safe-smart-account v1.4.1, EnabledModule checked on
  // an Elysium fork 2026-11-27). A module or a guard changes who can act for the owner of the registry and the router.
  ev("safe", "EnabledModule", [P("module", "address", true)], ["address"]),
  ev("safe", "DisabledModule", [P("module", "address", true)], ["address"]),
  ev("safe", "ExecutionFromModuleSuccess", [P("module", "address", true)], ["address"]),
  ev("safe", "ChangedGuard", [P("guard", "address", true)], ["address"]),
  ev("safe", "ChangedFallbackHandler", [P("handler", "address", true)], ["address"]),
  ev("safe", "AddedOwner", [P("owner", "address", true)], ["address"]),
  ev("safe", "RemovedOwner", [P("owner", "address", true)], ["address"]),
  ev("safe", "ChangedThreshold", [P("threshold", "uint")], ["uint256"]),
];
/** Safe 1.4.1 CompatibilityFallbackHandler on Elysium (docs/research/elysium-facts.md 5.1): the only handler expected. */
export const SAFE_FALLBACK_HANDLER = "0xfd0732dc9e303f09fcef3a7388ad10a83459ec99";
const BY_TOPIC = new Map(EVENTS.map((e) => [e.topic, e]));
export const topicsFor = (scopes: Scope[]) => EVENTS.filter((e) => scopes.includes(e.scope)).map((e) => e.topic);

export interface RawLog { address: string; topics: string[]; data: string; blockNumber: string; transactionHash: string; logIndex: string; blockTimestamp?: string }
export interface Decoded { name: string; scope: Scope; args: Record<string, string | bigint | boolean>; address: string; block: number; tx: string; logIndex: number; ts?: number }

function word(ty: Ty, hex: string): string | bigint | boolean {
  const w = hex.padStart(64, "0");
  if (ty === "address") return "0x" + w.slice(24).toLowerCase();
  if (ty === "bytes32") return "0x" + w.toLowerCase();
  if (ty === "bool") return BigInt("0x" + w) !== 0n;
  return BigInt("0x" + w);
}

export function decode(log: RawLog): Decoded | undefined {
  const def = BY_TOPIC.get(log.topics[0]?.toLowerCase());
  if (!def) return undefined;
  const args: Decoded["args"] = {};
  let t = 1, d = 0;
  const data = (log.data ?? "0x").slice(2);
  for (const p of def.params) {
    if (p.indexed) args[p.name] = word(p.ty, (log.topics[t++] ?? "0x").slice(2));
    else { args[p.name] = word(p.ty, data.slice(d * 64, d * 64 + 64)); d++; }
  }
  return {
    name: def.name, scope: def.scope, args, address: log.address.toLowerCase(), block: Number(BigInt(log.blockNumber)),
    tx: log.transactionHash, logIndex: Number(BigInt(log.logIndex)), ts: log.blockTimestamp ? Number(BigInt(log.blockTimestamp)) : undefined,
  };
}

// ───────────────────────────── context and state ─────────────────────────────

export interface Asset { symbol: string; token: string; decimals: number; fixedUsd: boolean; source: string }
export interface Ctx {
  chainId: number;
  names: Record<string, string>; // lower-case address -> contract name (deployments) or asset symbol (listings)
  assets: Record<string, Asset>; // lower-case token -> listing
  bookReporter?: string; // listings book.reporter: a BookOpened naming it is our book
  bookAdmins: string[]; // Safe(s) that open our book (config, plus the registry owner read at run time)
  outflowUsd: number; // one outflow at or above this many USD is reported
  burstCount: number; // more than this many outflows from one vault ...
  burstSecs: number; // ... inside this many seconds is reported as unusual
  priceUsd: Record<string, number | undefined>; // lower-case token -> USD per whole token (fixedUsd = 1; else the registry's own price, read each pass)
}
export interface State {
  chainId: number;
  lastBlock: number;
  vaults: string[];
  books: string[]; // our book ids
  delisted: { asset: string[]; adapter: string[] };
  outflows: Record<string, number[]>; // vault -> recent outflow times (unix s)
  conditions: Record<string, string>; // open condition key -> first seen (ISO); cleared with one all-clear line
  healthDigest?: string;
  relayerCeilingDay?: string;
}
export const emptyState = (chainId: number, lastBlock: number): State => ({
  chainId, lastBlock, vaults: [], books: [], delisted: { asset: [], adapter: [] }, outflows: {}, conditions: {},
});

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const nm = (ctx: Ctx, a: string) => (ctx.names[a.toLowerCase()] ? `${ctx.names[a.toLowerCase()]} (${short(a)})` : a);
const iso = (s: bigint | number) => new Date(Number(s) * 1000).toISOString().replace(".000Z", "Z");
const dur = (s: bigint | number) => { const n = Number(s); return n % 86400 === 0 ? `${n / 86400} day(s)` : n % 3600 === 0 ? `${n / 3600} h` : `${n} s`; };
const where = (d: Decoded) => `block ${d.block}, tx ${d.tx}`;
const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const add = (list: string[], v: string) => { if (!list.includes(v)) list.push(v); };
const drop = (list: string[], v: string) => { const i = list.indexOf(v); if (i >= 0) list.splice(i, 1); };
const RUNBOOK = "see contracts/RUNBOOK-TIMELOCK.md";
const ZERO_ADDR = "0x0000000000000000000000000000000000000000";

export function amountText(ctx: Ctx, token: string, amount: bigint): { text: string; usd?: number } {
  const a = ctx.assets[token.toLowerCase()];
  if (!a) return { text: `${amount} raw units of unlisted token ${token}` };
  const whole = Number(amount) / 10 ** a.decimals;
  const px = ctx.priceUsd[token.toLowerCase()];
  const v = px === undefined ? undefined : whole * px;
  const shown = whole.toLocaleString("en-US", { maximumFractionDigits: 6 });
  return { text: `${shown} ${a.symbol}${v === undefined ? " (no price read)" : ` (about ${usd(v)})`}`, usd: v };
}

/** Turns one decoded log into zero or more alerts and updates the state (vault set, our books, delist memory). */
export function classify(d: Decoded, ctx: Ctx, st: State): Alert[] {
  const a = d.args as Record<string, any>;
  const key = `${d.tx}:${d.logIndex}`;
  const C = nm(ctx, d.address);
  const out = (severity: Severity, text: string): Alert[] => [{ key, severity, text: `${text} (${where(d)})` }];
  switch (d.name) {
    case "OwnershipTransferStarted":
      if (a.newOwner === "0x0000000000000000000000000000000000000000") return out("NOTE", `${C}: the waiting owner change was cleared by the owner`);
      return out("ACT", `${C}: owner change started, from ${a.previousOwner} to ${a.newOwner}. It takes effect only when the new owner accepts. If the team did not start this, the current owner cancels it now by starting a transfer back to itself; ${RUNBOOK}`);
    case "OwnershipTransferred":
      if (a.previousOwner === "0x0000000000000000000000000000000000000000") return out("INFO", `${C}: first owner set to ${a.newOwner} at deploy`);
      return out("ACT", `${C}: owner is now ${a.newOwner} (was ${a.previousOwner}). Check this was the planned hand-over`);
    case "AssetQueued":
      return out("ACT", `Registry: listing of asset ${nm(ctx, a.token)} queued; it can be applied from ${iso(a.eta)}. Check it is on the day's sheet; if not, the Safe removes it with delistAsset; ${RUNBOOK}`);
    case "AssetSet": {
      const re = st.delisted.asset.includes(a.token); drop(st.delisted.asset, a.token);
      return out("NOTE", `Registry: asset ${nm(ctx, a.token)} ${re ? "relisted after an earlier delist" : "listed"}; agents may now trade it`);
    }
    case "AssetDelisted":
      add(st.delisted.asset, a.token);
      return out("NOTE", `Registry: asset ${nm(ctx, a.token)} delisted; agents can no longer buy it, owners can still withdraw it`);
    case "AdapterQueued":
      return out("ACT", `Registry: adapter ${nm(ctx, a.adapter)} queued; it can be applied from ${iso(a.eta)}. Check it is on the day's sheet; if not, the Safe removes it with removeAdapter; ${RUNBOOK}`);
    case "AdapterSet": {
      const kind = "adapter";
      const who = a.adapter as string;
      if (!a.on) { add(st.delisted[kind], who); return out("NOTE", `Registry: ${kind} ${nm(ctx, who)} removed; agents can no longer use it, exits are unaffected`); }
      const re = st.delisted[kind].includes(who); drop(st.delisted[kind], who);
      return out("NOTE", `Registry: ${kind} ${nm(ctx, who)} ${re ? "relisted after an earlier removal" : "listed"} after its delay`);
    }
    case "DelayQueued":
      return out("ACT", `Registry: timelock delay change to ${dur(a.delay)} queued; it can be applied from ${iso(a.eta)}. If not planned, the Safe cancels it with cancelQueuedDelay; ${RUNBOOK}`);
    case "DelaySet": return out("NOTE", `Registry: timelock delay is now ${dur(a.delay)}`);
    case "DelayCancelled": return out("NOTE", `Registry: queued delay change to ${dur(a.delay)} cancelled`);
    case "PlanQueued":
      return out("ACT", `Subscriptions: plan ${a.id} change queued (price ${Number(a.priceUsd6) / 1e6} USD per ${dur(a.periodSecs)}); it can be applied from ${iso(a.eta)}. If not planned, the Safe cancels it with cancelQueuedPlan; ${RUNBOOK}`);
    case "PlanSet": return out("NOTE", `Subscriptions: plan ${a.id} is now ${Number(a.priceUsd6) / 1e6} USD per ${dur(a.periodSecs)}, ${a.active ? "active" : "inactive"}`);
    case "PlanCancelled": return out("NOTE", `Subscriptions: queued change to plan ${a.id} cancelled`);
    case "PayeesQueued":
      return out("ACT", `Subscriptions: new payees queued (ops ${a.ops}, treasury ${a.treasury}, perks ${a.perks}, burn ${a.burn}); they can be applied from ${iso(a.eta)}. If not planned, the Safe cancels with cancelQueuedPayees; ${RUNBOOK}`);
    case "PayeesSet": return out("NOTE", `Subscriptions: payees are now ops ${a.ops}, treasury ${a.treasury}, perks ${a.perks}, burn ${a.burn}`);
    case "PayeesCancelled": return out("NOTE", `Subscriptions: queued payee change cancelled`);
    case "Paid": return out("INFO", `Subscriptions: plan ${a.planId} paid for ${a.periods} period(s)`);
    case "BookOpened": {
      const ours = (ctx.bookReporter && a.reporter === ctx.bookReporter.toLowerCase()) || ctx.bookAdmins.includes(a.admin);
      if (!ours) return out("INFO", `Receipt board: someone else's book ${short(a.id)} opened`);
      add(st.books, a.id);
      return out("NOTE", `Receipt board: our statement book ${short(a.id)} opened; reporter ${a.reporter}, a reporter change waits ${dur(a.rotationDelay)}`);
    }
    case "RotationQueued":
      if (!st.books.includes(a.id)) return out("INFO", `Receipt board: rotation queued in another book ${short(a.id)}`);
      return out("ACT", `Receipt board: reporter change queued in our book to ${a.reporter} (attestation ${short(a.attestation)}), effective from ${iso(a.eta)}. Check it matches a new enclave build; ${RUNBOOK}`);
    case "ReporterRotated":
      if (!st.books.includes(a.id)) return out("INFO", `Receipt board: reporter rotated in another book ${short(a.id)}`);
      return out("NOTE", `Receipt board: our book's reporter is now ${a.reporter} (attestation ${short(a.attestation)})`);
    case "RootPosted": return out("INFO", `Receipt board: ${st.books.includes(a.id) ? "our" : "another"} book posted epoch ${a.epoch} (${a.leaves} leaves)`);
    case "VaultOpened":
      add(st.vaults, a.vault);
      return out("INFO", `Factory: vault ${a.vault} opened`);
    case "PolicySet": return out("INFO", `Vault ${short(d.address)}: policy set, agent ${a.agent} until ${iso(a.agentUntil)}`);
    case "AgentRevoked": return out("INFO", `Vault ${short(d.address)}: agent revoked by the owner`);
    case "Swapped": return out("INFO", `Vault ${short(d.address)}: swapped ${amountText(ctx, a.tokenIn, a.amountIn).text} for ${amountText(ctx, a.tokenOut, a.amountOut).text}`);
    case "HyperCoreAccountBound":
      return out("INFO", a.hlAccount === "0x0000000000000000000000000000000000000000"
        ? `Vault ${short(d.address)}: HyperCore binding cleared`
        : `Vault ${short(d.address)}: bound to HyperCore account ${a.hlAccount} (registrar ${a.registrar}); store-only, no funds move`);
    case "Withdrawn":
      return outflow(d, ctx, st, out);
    case "EnabledModule":
      return out("ACT", `Owner Safe ${short(d.address)}: module ${a.module} enabled. A module acts as the Safe with no signatures, so the threshold no longer protects the registry and the router. If not planned, the signers disable it now (disableModule); ${RUNBOOK}`);
    case "DisabledModule": return out("NOTE", `Owner Safe ${short(d.address)}: module ${a.module} disabled`);
    case "ExecutionFromModuleSuccess":
      return out("ACT", `Owner Safe ${short(d.address)}: module ${a.module} executed a transaction as the Safe without signatures. Check what it did; ${RUNBOOK}`);
    case "ChangedGuard":
      return out(a.guard === ZERO_ADDR ? "NOTE" : "ACT", a.guard === ZERO_ADDR
        ? `Owner Safe ${short(d.address)}: guard removed`
        : `Owner Safe ${short(d.address)}: guard ${a.guard} set. A guard can block the Safe's transactions, cancels included. If not planned, the signers remove it (setGuard to zero); ${RUNBOOK}`);
    case "ChangedFallbackHandler":
      return out(a.handler === ZERO_ADDR || a.handler === SAFE_FALLBACK_HANDLER ? "NOTE" : "ACT", a.handler === ZERO_ADDR || a.handler === SAFE_FALLBACK_HANDLER
        ? `Owner Safe ${short(d.address)}: fallback handler set to ${a.handler === ZERO_ADDR ? "none" : "the Safe 1.4.1 CompatibilityFallbackHandler"}`
        : `Owner Safe ${short(d.address)}: fallback handler changed to ${a.handler}, not the Safe 1.4.1 one. It answers isValidSignature for the Safe; if not planned, the signers set it back; ${RUNBOOK}`);
    case "AddedOwner": return out("ACT", `Owner Safe ${short(d.address)}: signer ${a.owner} added. Check this was planned`);
    case "RemovedOwner": return out("ACT", `Owner Safe ${short(d.address)}: signer ${a.owner} removed. Check this was planned`);
    case "ChangedThreshold": return out("ACT", `Owner Safe ${short(d.address)}: threshold is now ${a.threshold}. Check this was planned (at least 2 on mainnet)`);
  }
  return [];
}

function outflow(d: Decoded, ctx: Ctx, st: State, out: (s: Severity, t: string) => Alert[]): Alert[] {
  const a = d.args as Record<string, any>;
  const amt = amountText(ctx, a.token, a.amount);
  const what = `owner withdrew ${amt.text} to ${a.to}`;
  const reasons: string[] = [];
  if (!ctx.assets[a.token]) reasons.push("the token is not on the listing");
  if (amt.usd !== undefined && amt.usd >= ctx.outflowUsd) reasons.push(`at or above the ${usd(ctx.outflowUsd)} line`);
  if (d.ts !== undefined) {
    const times = (st.outflows[d.address] ?? []).filter((t) => d.ts! - t < ctx.burstSecs);
    times.push(d.ts);
    st.outflows[d.address] = times;
    if (times.length > ctx.burstCount) reasons.push(`${times.length} outflows from this vault within ${dur(ctx.burstSecs)}`);
  }
  if (!reasons.length) return out("INFO", `Vault ${short(d.address)}: ${what}`);
  return out("ACT", `Vault ${d.address}: ${what}; reported because ${reasons.join(" and ")}. Owners may always withdraw; check it matches a known user, and nothing on chain is paused by this watcher`);
}

// ───────────────────────────── conditions read each pass (not logs) ─────────────────────────────

/** Open/close one condition: one alert when it starts, one all-clear when it ends, nothing in between. */
export function condition(st: State, key: string, open: boolean, nowIso: string, startText: string, clearText: string, sev: Severity = "ACT"): Alert[] {
  if (open && !st.conditions[key]) { st.conditions[key] = nowIso; return [{ key: `${key}@${nowIso}`, severity: sev, text: startText }]; }
  if (!open && st.conditions[key]) { const since = st.conditions[key]; delete st.conditions[key]; return [{ key: `${key}:clear@${nowIso}`, severity: "NOTE", text: `${clearText} (open since ${since})` }]; }
  return [];
}

/** Relayer /metrics text: one alert per UTC day when allowance-paid gas reaches the ceiling (mirrors the relayer's own). */
export function checkRelayer(st: State, metrics: string, nowSec: number): Alert[] {
  const num = (re: RegExp) => { const m = metrics.match(re); return m ? Number(m[1]) : undefined; };
  const out = relayerGas(st, num, nowSec);
  const used = num(/^relayer_allowance_gas_used\{window="day"\}\s+([0-9.e+]+)/m);
  const cap = num(/^relayer_allowance_gas_ceiling\s+([0-9.e+]+)/m);
  if (used === undefined || cap === undefined || cap <= 0) return out;
  const day = iso(nowSec).slice(0, 10);
  if (used < cap || st.relayerCeilingDay === day) return out;
  st.relayerCeilingDay = day;
  return [...out, { key: `relayer-ceiling:${day}`, severity: "ACT", text: `Relayer allowance ceiling reached: ${used} of ${cap} gas today. Exits past it use the shared pool, then users are told to send their signed exit themselves, until 00:00 UTC. Check for one actor filling it (runbook relayer.md); nothing is paused` }];
}

/** Relayer HYPE balance from its own /metrics gauges: one ACT line when the balance is empty or the relayer marks its
 *  runway low (under 7 days), one all-clear when it recovers. Alerts only: the watcher never sends funds. A relayer
 *  out of gas never blocks an exit (owners can send their signed exit themselves); it only stops the free relay. */
function relayerGas(st: State, num: (re: RegExp) => number | undefined, nowSec: number): Alert[] {
  const bal = num(/^relayer_balance_hype\s+([0-9.e+-]+)/m);
  if (bal === undefined) return [];
  const low = bal <= 0 || num(/^relayer_runway_low\s+([0-9.e+-]+)/m) === 1;
  const days = num(/^relayer_runway_days\s+([0-9.e+-]+)/m);
  const topUp = num(/^relayer_topup_hype\s+([0-9.e+-]+)/m);
  const left = `${bal} HYPE${days === undefined ? "" : `, about ${days.toFixed(1)} days`}`;
  return condition(st, "relayer-gas-low", low, iso(nowSec),
    `Relayer HYPE balance low: ${left}. Top up the relayer wallet with HYPE${topUp ? ` (about ${topUp} HYPE gives 30 days)` : ""}; until then users send their signed exit themselves`,
    `Relayer HYPE balance recovered: ${left}`);
}

/** Enclave /v1/health: the version and compose hash form the digest; any change is reported once. */
export function checkHealth(st: State, body: unknown, nowIso: string, err?: string): Alert[] {
  if (err !== undefined || typeof body !== "object" || body === null) {
    return condition(st, "enclave-health", true, nowIso, `Enclave health could not be read: ${err ?? "bad reply"}`, "Enclave health reads again", "ACT");
  }
  const b = body as { version?: string; composeHash?: string; ok?: boolean };
  const out = condition(st, "enclave-health", false, nowIso, "", "Enclave health reads again");
  const digest = `${b.version ?? "?"}/${b.composeHash || "none"}`;
  if (st.healthDigest === undefined) { st.healthDigest = digest; return [...out, { key: `enclave-digest:${digest}`, severity: "INFO", text: `Enclave digest first seen: ${digest}` }]; }
  if (st.healthDigest === digest) return out;
  const was = st.healthDigest; st.healthDigest = digest;
  return [...out, { key: `enclave-digest:${digest}`, severity: "ACT", text: `Enclave digest changed from ${was} to ${digest}. Check it matches a planned, reproducible build and that the reporter rotation for it is queued` }];
}
