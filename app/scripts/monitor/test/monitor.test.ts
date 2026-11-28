// Watcher tests on recorded logs only: the network is switched off for the whole file.
//   cd app/scripts/monitor && bun test
import { afterAll, beforeAll, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { keccak256 } from "../keccak.ts";
import {
  EVENTS, checkHealth, checkRelayer, classify, decode, emptyState,
  type Ctx, type RawLog, type State,
} from "../events.ts";
import { DEFAULTS, ROOT, loadChainFiles, packRecording, unpackRecording, loadConfig, makeCtx, runPass, telegramMessages, type Source } from "../watch.ts";

const realFetch = globalThis.fetch;
beforeAll(() => { globalThis.fetch = (() => { throw new Error("network is off in tests"); }) as any; });
afterAll(() => { globalThis.fetch = realFetch; });

const FX = path.join(import.meta.dir, "fixtures");
const REG = "0x00000000000000000000000000000000000000a1";
const ROUTER = "0x00000000000000000000000000000000000000a2";
const BOARD = "0x00000000000000000000000000000000000000a3";
const FACTORY = "0x00000000000000000000000000000000000000a4";
const USDC = "0x00000000000000000000000000000000000000b1";
const WHYPE = "0x00000000000000000000000000000000000000b2";
const UNLISTED = "0x00000000000000000000000000000000000000c1";
const SAFE = "0x00000000000000000000000000000000000000d1";
const REPORTER = "0x00000000000000000000000000000000000000d2";
const VAULT = "0x00000000000000000000000000000000000000e1";
const ZERO = "0x0000000000000000000000000000000000000000";
const BOOK = "0x" + "11".repeat(32);
const OTHER_BOOK = "0x" + "22".repeat(32);

const w = (v: string | bigint | number | boolean) =>
  typeof v === "string" ? v.slice(2).toLowerCase().padStart(64, "0") : BigInt(typeof v === "boolean" ? (v ? 1 : 0) : v).toString(16).padStart(64, "0");
let li = 0;
/** Encodes a log the way the node returns it, from the watcher's own event table (the shape eth_getLogs records). */
function log(address: string, name: string, args: Record<string, string | bigint | number | boolean>, block = 100, ts?: number): RawLog {
  const def = EVENTS.find((e) => e.name === name)!;
  const topics = [def.topic], data: string[] = [];
  for (const p of def.params) (p.indexed ? topics : data).push((p.indexed ? "0x" : "") + w(args[p.name]));
  return {
    address, topics, data: "0x" + data.join(""), blockNumber: "0x" + block.toString(16), transactionHash: "0x" + (++li).toString(16).padStart(64, "0"),
    logIndex: "0x0", ...(ts === undefined ? {} : { blockTimestamp: "0x" + ts.toString(16) }),
  };
}

function ctx(): Ctx {
  return {
    chainId: 99801, names: { [REG]: "AgentRegistry", [ROUTER]: "SubscriptionRouter", [USDC]: "USDC", [WHYPE]: "WHYPE" },
    assets: {
      [USDC]: { symbol: "USDC", token: USDC, decimals: 6, fixedUsd: true, source: ZERO },
      [WHYPE]: { symbol: "WHYPE", token: WHYPE, decimals: 18, fixedUsd: false, source: UNLISTED },
    },
    bookReporter: REPORTER, bookAdmins: [SAFE], outflowUsd: 100_000, burstCount: 2, burstSecs: 3600, priceUsd: { [USDC]: 1, [WHYPE]: 250 },
  };
}
const run = (c: Ctx, st: State, l: RawLog) => classify(decode(l)!, c, st);

test("keccak256 matches known Ethereum topics", () => {
  expect(keccak256("")).toBe("0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"); // not-a-key: public topic hash
  expect(keccak256("Transfer(address,address,uint256)")).toBe("0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"); // not-a-key: public topic hash
  expect(keccak256("OwnershipTransferred(address,address)")).toBe("0x8be0079c531659141344cd1fd0a4f28419497f9722a3daafe3b4186f6b6457e0"); // not-a-key: public topic hash
  expect(keccak256("a".repeat(200)).length).toBe(66); // more than one 136-byte block
});

test("every watched event is still declared, with the same types, in contracts/src", () => {
  const sigs = new Set<string>();
  const walk = (d: string) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (p.endsWith(".sol")) {
    for (const m of fs.readFileSync(p, "utf8").matchAll(/event\s+(\w+)\(([^)]*)\)/g)) {
      const types = m[2].split(",").map((s) => s.trim().split(/\s+/)[0]).filter(Boolean);
      sigs.add(`${m[1]}(${types.join(",")})`);
    } } } };
  walk(path.join(ROOT, "contracts/src"));
  for (const e of EVENTS.filter((x) => x.scope !== "safe")) expect(sigs.has(e.sig)).toBe(true);
  expect(EVENTS.filter((x) => x.scope !== "safe").length).toBe(27);
  // the owner Safe's events are Safe 1.4.1's own (not in contracts/src); topics are the public keccak of the signature
  expect(EVENTS.find((e) => e.name === "EnabledModule")!.topic).toBe("0xecdf3a3effea5783a3c4c2140e677577666428d44ed9d474a0b3a4c9943f8440"); // not-a-key: public topic hash
  expect(EVENTS.filter((x) => x.scope === "safe").map((e) => e.name)).toEqual([
    "EnabledModule", "DisabledModule", "ExecutionFromModuleSuccess", "ChangedGuard", "ChangedFallbackHandler", "AddedOwner", "RemovedOwner", "ChangedThreshold",
  ]);
});

test("owner Safe: a module, a guard, an unknown fallback handler or a signer change needs a look (P-J-01)", () => {
  const c = ctx(), st = emptyState(99801, 0);
  const sev = (l: RawLog) => run(c, st, l)[0].severity;
  expect(sev(log(SAFE, "EnabledModule", { module: UNLISTED }))).toBe("ACT");
  expect(run(c, st, log(SAFE, "EnabledModule", { module: UNLISTED }))[0].text).toContain("no signatures");
  expect(sev(log(SAFE, "ExecutionFromModuleSuccess", { module: UNLISTED }))).toBe("ACT");
  expect(sev(log(SAFE, "DisabledModule", { module: UNLISTED }))).toBe("NOTE");
  expect(sev(log(SAFE, "ChangedGuard", { guard: UNLISTED }))).toBe("ACT");
  expect(sev(log(SAFE, "ChangedGuard", { guard: ZERO }))).toBe("NOTE");
  expect(sev(log(SAFE, "ChangedFallbackHandler", { handler: UNLISTED }))).toBe("ACT");
  expect(sev(log(SAFE, "ChangedFallbackHandler", { handler: "0xfd0732dc9e303f09fcef3a7388ad10a83459ec99" }))).toBe("NOTE");
  expect(sev(log(SAFE, "ChangedFallbackHandler", { handler: ZERO }))).toBe("NOTE");
  expect(sev(log(SAFE, "AddedOwner", { owner: UNLISTED }))).toBe("ACT");
  expect(sev(log(SAFE, "RemovedOwner", { owner: UNLISTED }))).toBe("ACT");
  expect(sev(log(SAFE, "ChangedThreshold", { threshold: 1 }))).toBe("ACT");
});

test("owner and 2-step transfers: start and change need a look, the deploy-time owner is info", () => {
  const c = ctx(), st = emptyState(99801, 0);
  expect(run(c, st, log(REG, "OwnershipTransferred", { previousOwner: ZERO, newOwner: SAFE }))[0].severity).toBe("INFO");
  const s = run(c, st, log(REG, "OwnershipTransferStarted", { previousOwner: SAFE, newOwner: REPORTER }))[0];
  expect(s.severity).toBe("ACT");
  expect(s.text).toContain("AgentRegistry");
  expect(s.text).toContain("RUNBOOK-TIMELOCK.md");
  expect(run(c, st, log(ROUTER, "OwnershipTransferred", { previousOwner: SAFE, newOwner: REPORTER }))[0].severity).toBe("ACT");
  expect(run(c, st, log(REG, "OwnershipTransferStarted", { previousOwner: SAFE, newOwner: ZERO }))[0].text).toContain("cleared");
});

test("every timelock queue needs a look; apply and cancel are notes", () => {
  const c = ctx(), st = emptyState(99801, 0);
  const sev = (l: RawLog) => run(c, st, l)[0].severity;
  expect(sev(log(REG, "AssetQueued", { token: WHYPE, eta: 1_800_000_000 }))).toBe("ACT");
  expect(run(c, st, log(REG, "AdapterQueued", { adapter: FACTORY, eta: 1_800_000_000 }))[0].text).toContain("2027-01-15T08:00:00Z");
  expect(sev(log(REG, "DelayQueued", { delay: 172800, eta: 1 }))).toBe("ACT");
  expect(sev(log(REG, "DelaySet", { delay: 172800 }))).toBe("NOTE");
  expect(run(c, st, log(REG, "DelayCancelled", { delay: 172800 }))[0].text).toContain("2 day(s)");
  expect(sev(log(ROUTER, "PlanQueued", { id: 1, priceUsd6: 9_000_000, periodSecs: 2_592_000, eta: 1 }))).toBe("ACT");
  expect(sev(log(ROUTER, "PlanSet", { id: 1, priceUsd6: 9_000_000, periodSecs: 2_592_000, active: true }))).toBe("NOTE");
  expect(sev(log(ROUTER, "PlanCancelled", { id: 1 }))).toBe("NOTE");
  expect(sev(log(ROUTER, "PayeesQueued", { ops: SAFE, treasury: SAFE, perks: SAFE, burn: SAFE, eta: 1 }))).toBe("ACT");
  expect(sev(log(ROUTER, "PayeesSet", { ops: SAFE, treasury: SAFE, perks: SAFE, burn: SAFE }))).toBe("NOTE");
  expect(sev(log(ROUTER, "PayeesCancelled", {}))).toBe("NOTE");
  expect(sev(log(ROUTER, "Paid", { accountTag: BOOK, planId: 1, periods: 1, paidUntil: 1, amount: 1 }))).toBe("INFO");
});

test("delist then relist is named as a relist, for assets and adapters", () => {
  const c = ctx(), st = emptyState(99801, 0);
  expect(run(c, st, log(REG, "AssetSet", { token: WHYPE }))[0].text).toContain("asset WHYPE");
  expect(run(c, st, log(REG, "AssetDelisted", { token: WHYPE }))[0].text).toContain("delisted");
  expect(run(c, st, log(REG, "AssetSet", { token: WHYPE }))[0].text).toContain("relisted");
  expect(st.delisted.asset).toEqual([]);
  expect(run(c, st, log(REG, "AdapterSet", { adapter: FACTORY, on: false }))[0].text).toContain("adapter");
  expect(run(c, st, log(REG, "AdapterSet", { adapter: FACTORY, on: true }))[0].text).toContain("relisted");
});

test("reporter rotation alerts only for our book (found by reporter or by the Safe as admin)", () => {
  const c = ctx(), st = emptyState(99801, 0);
  expect(run(c, st, log(BOARD, "BookOpened", { id: BOOK, admin: SAFE, reporter: REPORTER, attestation: BOOK, rotationDelay: 86400 }))[0].severity).toBe("NOTE");
  expect(run(c, st, log(BOARD, "BookOpened", { id: OTHER_BOOK, admin: VAULT, reporter: VAULT, attestation: BOOK, rotationDelay: 86400 }))[0].severity).toBe("INFO");
  expect(st.books).toEqual([BOOK]);
  expect(run(c, st, log(BOARD, "RotationQueued", { id: BOOK, reporter: VAULT, attestation: BOOK, eta: 1 }))[0].severity).toBe("ACT");
  expect(run(c, st, log(BOARD, "RotationQueued", { id: OTHER_BOOK, reporter: VAULT, attestation: BOOK, eta: 1 }))[0].severity).toBe("INFO");
  expect(run(c, st, log(BOARD, "ReporterRotated", { id: BOOK, reporter: VAULT, attestation: BOOK }))[0].severity).toBe("NOTE");
  expect(run(c, st, log(BOARD, "RootPosted", { id: BOOK, epoch: 3, root: BOOK, dataHash: BOOK, leaves: 2 }))[0].text).toContain("our book posted epoch 3");
});

test("vault outflows: small is info; large, unlisted or a burst needs a look", () => {
  const c = ctx(), st = emptyState(99801, 0);
  const small = run(c, st, log(VAULT, "Withdrawn", { token: USDC, to: SAFE, amount: 5_000_000_000n }, 100, 1000))[0];
  expect(small.severity).toBe("INFO");
  expect(small.text).toContain("5,000 USDC (about $5,000)");
  const big = run(c, st, log(VAULT, "Withdrawn", { token: WHYPE, to: SAFE, amount: 500n * 10n ** 18n }, 101, 5000))[0];
  expect(big.severity).toBe("ACT");
  expect(big.text).toContain("$125,000");
  expect(big.text).toContain("Owners may always withdraw");
  const unlisted = run(c, st, log(VAULT, "Withdrawn", { token: UNLISTED, to: SAFE, amount: 1n }, 102, 9000))[0];
  expect(unlisted.text).toContain("not on the listing");
  const st2 = emptyState(99801, 0);
  const sevs = [1, 2, 3].map((i) => run(c, st2, log(VAULT, "Withdrawn", { token: USDC, to: SAFE, amount: 1n }, 100 + i, 1000 + i))[0].severity);
  expect(sevs).toEqual(["INFO", "INFO", "ACT"]);
});

test("the retired venue events are no longer watched, the HyperCore binding is, and no Chainlink feed is read", () => {
  for (const n of ["VenueAccountSet", "VenueFunded", "VenueQueued", "VenueSet"]) expect(EVENTS.some((e) => e.name === n)).toBe(false);
  const c = ctx(), st = emptyState(99801, 0);
  expect(run(c, st, log(VAULT, "HyperCoreAccountBound", { hlAccount: SAFE, registrar: REPORTER }))[0]).toMatchObject({ severity: "INFO", text: expect.stringContaining("no funds move") });
  expect(run(c, st, log(VAULT, "HyperCoreAccountBound", { hlAccount: ZERO, registrar: ZERO }))[0].text).toContain("cleared");
  expect(fs.readFileSync(path.join(import.meta.dir, "..", "watch.ts"), "utf8")).not.toContain("latestRoundData");
});

test("a priced asset is valued at the registry's own price; a failed read is a note, not an alert", async () => {
  const dep = { chainId: 99801, addresses: { AgentRegistry: REG }, blocks: { AgentRegistry: 100 } };
  const cfg = { ...DEFAULTS, bookAdmins: [SAFE], outflowUsd: 100_000, burstCount: 5, burstSecs: 3600, chunkBlocks: 1000, confirmations: 2 };
  const sel = (sig: string) => keccak256(sig).slice(0, 10);
  const views: Record<string, string> = { [`${REG}:${sel("owner()")}`]: "0x" + w(SAFE), [`${REG}:${sel("pendingOwner()")}`]: "0x" + w(ZERO) };
  const priced = { ...views, [`${REG}:${sel("priceUsd18(address)")}${w(WHYPE)}`]: "0x" + w(3n * 10n ** 19n) }; // 30 USD, 18 decimals
  const mk = (failPrice: boolean) => recorded([], failPrice ? views : priced, 102, 1000);
  const c1 = ctx();
  const ok = await runPass(mk(false), c1, emptyState(99801, 99), dep, cfg, {});
  expect(c1.priceUsd[WHYPE]).toBe(30);
  expect(ok.alerts).toEqual([]);
  const c2 = ctx();
  const bad = await runPass(mk(true), c2, emptyState(99801, 99), dep, cfg, {});
  expect(bad.alerts).toEqual([]);
  expect(bad.notes.some((n) => n.includes("WHYPE price read failed"))).toBe(true);
});

test("relayer allowance ceiling: once per UTC day, nothing below the ceiling", () => {
  const st = emptyState(99801, 0);
  const m = (used: number) => `# HELP x\nrelayer_allowance_gas_used{window="day"} ${used}\nrelayer_allowance_gas_ceiling 30000000\n`;
  const t = Date.parse("2026-11-12T10:00:00Z") / 1000;
  expect(checkRelayer(st, m(29_999_999), t)).toEqual([]);
  expect(checkRelayer(st, m(30_000_000), t)[0].text).toContain("ceiling reached");
  expect(checkRelayer(st, m(31_000_000), t + 60)).toEqual([]);
  expect(checkRelayer(st, m(30_000_000), t + 86400).length).toBe(1);
  expect(checkRelayer(st, "garbage", t)).toEqual([]);
});

test("enclave health digest: first seen is info, a change needs a look, unreachable alerts once then clears", () => {
  const st = emptyState(99801, 0), now = "2026-11-12T00:00:00Z";
  expect(checkHealth(st, { ok: true, version: "1", composeHash: "aa" }, now)[0].severity).toBe("INFO");
  expect(checkHealth(st, { ok: true, version: "1", composeHash: "aa" }, now)).toEqual([]);
  const ch = checkHealth(st, { ok: true, version: "2", composeHash: "bb" }, now);
  expect(ch[0].severity).toBe("ACT");
  expect(ch[0].text).toContain("from 1/aa to 2/bb");
  expect(checkHealth(st, undefined, now, "HTTP 502")[0].text).toContain("could not be read");
  expect(checkHealth(st, undefined, now, "HTTP 502")).toEqual([]);
  expect(checkHealth(st, { version: "2", composeHash: "bb" }, now)[0].text).toContain("reads again");
});

/** A Source over recorded logs and recorded view replies: no network. */
function recorded(logs: RawLog[], calls: Record<string, string>, head: number, now: number): Source & { calls: string[] } {
  const seen: string[] = [];
  return {
    calls: seen,
    blockNumber: async () => head,
    getLogs: async (from, to, addresses, topics) => logs.filter((l) => {
      const b = Number(BigInt(l.blockNumber));
      return b >= from && b <= to && addresses.map((a) => a.toLowerCase()).includes(l.address.toLowerCase()) && topics.includes(l.topics[0]);
    }),
    call: async (to, data) => { seen.push(data.slice(0, 10)); const k = `${to.toLowerCase()}:${data}`; if (!(k in calls)) throw new Error("execution reverted"); return calls[k]; },
    blockTime: async (n) => 1_000_000 + n,
    now: () => now,
    fetchText: async () => { throw new Error("not recorded"); },
  };
}

test("a pass finds vaults from the factory in the same chunk, and a restart from the state does not re-alert", async () => {
  const dep = { chainId: 99801, addresses: { AgentRegistry: REG, SubscriptionRouter: ROUTER, ReceiptBoard: BOARD, AgentVaultFactory: FACTORY }, blocks: { AgentRegistry: 100 } };
  const cfg = { ...DEFAULTS, chunkBlocks: 50 };
  const logs = [
    log(REG, "OwnershipTransferred", { previousOwner: ZERO, newOwner: SAFE }, 100),
    log(FACTORY, "VaultOpened", { vault: VAULT, owner: SAFE, salt: BOOK }, 120),
    log(VAULT, "Withdrawn", { token: USDC, to: SAFE, amount: 200_000_000_000n }, 121),
    log(REG, "AdapterQueued", { adapter: FACTORY, eta: 1 }, 180),
  ];
  const owner = "0x" + w(SAFE), pending = "0x" + w(REPORTER);
  const calls = { [`${REG}:0x8da5cb5b`]: owner, [`${REG}:0xe30c3978`]: "0x" + w(ZERO), [`${ROUTER}:0x8da5cb5b`]: owner, [`${ROUTER}:0xe30c3978`]: pending };
  const src = recorded(logs, calls, 200, 2_000_000_000);
  const c = makeCtx(99801, dep, { assets: [{ ...ctx().assets[USDC] }] }, cfg);
  const st = emptyState(99801, 99);
  const r = await runPass(src, c, st, dep, cfg, {});
  expect(st.vaults).toEqual([VAULT]);
  expect(r.counts).toEqual({ OwnershipTransferred: 1, VaultOpened: 1, Withdrawn: 1, AdapterQueued: 1 });
  expect(r.alerts.filter((a) => a.severity === "ACT").map((a) => a.text.slice(0, 30))).toEqual([
    "SubscriptionRouter: an owner c", `Vault ${VAULT}`.slice(0, 30), "Registry: adapter AgentVaultFa",
  ]);
  expect(st.lastBlock).toBe(198); // head minus 2 confirmations
  // views only: owner, pendingOwner, and the owner Safe's getModulesPaginated / getStorageAt
  expect(src.calls.every((s) => ["0x8da5cb5b", "0xe30c3978", "0xcc2f8452", "0x5624b25b"].includes(s))).toBe(true);
  expect(r.notes.some((n) => n.startsWith(`owner Safe ${SAFE} read failed`))).toBe(true); // not recorded: a note, no alert
  const again = await runPass(src, c, JSON.parse(JSON.stringify(st)), dep, cfg, {});
  expect(again.alerts).toEqual([]);
});

test("a pass reads the owner Safe's modules, guard and handler each pass and watches its events (P-J-01)", async () => {
  const dep = { chainId: 99801, addresses: { AgentRegistry: REG, SubscriptionRouter: ROUTER }, blocks: { AgentRegistry: 100 } };
  const cfg = { ...DEFAULTS, chunkBlocks: 50 };
  const owner = "0x" + w(SAFE);
  const page = (n: number) => "0x" + w(64) + w(1) + w(n) + (n ? w(UNLISTED) : "");
  const slotWord = (a: string) => "0x" + w(32) + w(32) + w(a);
  const views = (mods: number, guard: string, handler: string) => ({
    [`${REG}:0x8da5cb5b`]: owner, [`${REG}:0xe30c3978`]: "0x" + w(ZERO), [`${ROUTER}:0x8da5cb5b`]: owner, [`${ROUTER}:0xe30c3978`]: "0x" + w(ZERO),
    [`${SAFE}:0xcc2f8452${w(1)}${w(10)}`]: page(mods),
    [`${SAFE}:0x5624b25b4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8${w(1)}`]: slotWord(guard), // not-a-key: public Safe code hash, storage slot or test word
    [`${SAFE}:0x5624b25b6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5${w(1)}`]: slotWord(handler), // not-a-key: public Safe code hash, storage slot or test word
  });
  const c = makeCtx(99801, dep, { assets: [{ ...ctx().assets[USDC] }] }, cfg);
  const st = emptyState(99801, 99);
  const clean = await runPass(recorded([], views(0, ZERO, "0xfd0732dc9e303f09fcef3a7388ad10a83459ec99"), 200, 2_000_000_000), c, st, dep, cfg, {});
  expect(clean.alerts).toEqual([]);
  const logs = [log(SAFE, "EnabledModule", { module: UNLISTED }, 250)];
  const bad = await runPass(recorded(logs, views(1, UNLISTED, UNLISTED), 300, 2_000_000_100), c, st, dep, cfg, {});
  const acts = bad.alerts.filter((a) => a.severity === "ACT").map((a) => a.text);
  expect(acts.some((t) => t.includes("1 module(s) enabled"))).toBe(true);
  expect(acts.some((t) => t.includes(`guard ${UNLISTED} set`))).toBe(true);
  expect(acts.some((t) => t.includes(`fallback handler is ${UNLISTED}`))).toBe(true);
  expect(acts.some((t) => t.includes(`module ${UNLISTED} enabled`))).toBe(true); // the log
  expect(bad.counts).toEqual({ EnabledModule: 1 });
});

test("the recorded testnet 46630 logs replay to the same counts as the first live run", async () => {
  const rec = unpackRecording(fs.readFileSync(path.join(FX, "testnet-46630.json"), "utf8"));
  // the Robinhood Chain testnet deployment and listing this recording was taken against (kept with it as fixtures)
  const dep = JSON.parse(fs.readFileSync(path.join(FX, "testnet-46630.deployment.json"), "utf8"));
  const listing = JSON.parse(fs.readFileSync(path.join(FX, "testnet-46630.listing.json"), "utf8"));
  const cfg = { ...loadConfig(path.join(import.meta.dir, "..", "config.example.json"), {}) };
  const src = recorded(rec.logs, rec.calls, rec.head, rec.now);
  const st = emptyState(99801, Math.min(...Object.values(dep.blocks)) - 1);
  const r = await runPass(src, makeCtx(46630, dep, listing, cfg), st, dep, cfg, { to: rec.to });
  const { VenueAccountSet: _a, VenueQueued: _b, VenueSet: _c, ...watched } = rec.counts; // retired events, no longer watched
  expect(r.counts).toEqual(watched);
  expect(st.vaults.length).toBe(rec.vaults);
  expect(rec.counts.Withdrawn).toBe(6);
  expect(unpackRecording(packRecording(rec))).toEqual(rec);
  expect(fs.readFileSync(path.join(FX, "testnet-46630.json"), "utf8")).not.toMatch(/0x[0-9a-fA-F]{64}/);
});

test("telegram: info is never sent, a flood becomes one summary, and no token or chat id is committed", () => {
  const a = (severity: "ACT" | "NOTE" | "INFO", i: number) => ({ key: String(i), severity, text: `line ${i}` });
  expect(telegramMessages([a("INFO", 1), a("ACT", 2)], 46630, 10)).toEqual(["Subrosa watcher, chain 46630\nNeeds a look: line 2"]);
  const flood = telegramMessages(Array.from({ length: 12 }, (_, i) => a("NOTE", i)), 46630, 10);
  expect(flood.length).toBe(1);
  expect(flood[0]).toContain("12 lines in one pass");
  const dir = path.join(import.meta.dir, "..");
  for (const f of ["watch.ts", "events.ts", "keccak.ts", "config.example.json"]) {
    const s = fs.readFileSync(path.join(dir, f), "utf8");
    expect(s).not.toMatch(/\d{8,10}:[A-Za-z0-9_-]{30,}/); // bot token shape
    expect(s).not.toMatch(/"chat_id"\s*:\s*"?-?\d/);
    expect(s).not.toMatch(/eth_sendRawTransaction|eth_sendTransaction|eth_sign|personal_sign|privateKey/);
  }
  expect(loadConfig(path.join(dir, "config.example.json"), {}).securityContact).toBe("report privately through GitHub's private vulnerability reporting on this repository");
  expect(loadConfig(undefined, { MONITOR_SECURITY_CONTACT: "x@example.invalid" }).securityContact).toBe("x@example.invalid");
});
