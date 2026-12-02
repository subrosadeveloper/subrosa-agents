// Launch-day usage report (crypto-usage-report): deposits and withdrawals from the deploy record's contracts, team-
// funded wallets left out through the funding map and on-chain team transfers, MCP calls from the access log, gas
// runway from logged balance reads, and the markdown and Telegram drafts. The chain reader runs against a JSON-RPC
// server started here on 127.0.0.1 that answers only read methods, so a write or a signature would fail the test.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { encodeAbiParameters, encodeEventTopics, parseAbi, type Address, type Hex } from "viem";
import {
  countFlows, countMcp, parseDeployRecord, parseFundingMap, parseReadings, parseWallets, readFlows, renderMarkdown,
  renderTelegram, runway, TELEGRAM_MAX, dayText, zones, whoIsTeam, type LaunchReport, type WalletRunway,
} from "../../src/usage/launch";
import { saveDrafts } from "../../src/usage/drafts";
import { main, run } from "../../src/usage/main";

const ABI = parseAbi([
  "event VaultOpened(address indexed vault, address indexed owner, bytes32 salt)",
  "event PolicySet(address indexed agent, uint64 agentUntil, uint64 dayCapUsd6, uint64 maxTradeUsd6, uint16 slipBps)",
  "event AssetSet(address indexed token)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Withdrawn(address indexed token, address indexed to, uint256 amount)",
  "event EthWithdrawn(address indexed to, uint256 amount)",
]);
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const FACTORY = addr(0xfac), REGISTRY = addr(0x5e9), USDC = addr(0x05dc), OTHER_TOKEN = addr(0x0bad);
const V1 = addr(0xa1), V2 = addr(0xa2), V3 = addr(0xa3);
const O1 = addr(0xb1), O2 = addr(0xb2), O3 = addr(0xb3);
const TEAM = addr(0x7ea), FUNDER = addr(0xf0d), AGENT = addr(0xc1), STRANGER = addr(0xd1);
const HEAD = 40;
const UNTIL = 1_900_000_000;
const SALT = `0x${"01".repeat(32)}` as Hex;
const u256 = (n: bigint) => encodeAbiParameters([{ type: "uint256" }], [n]);

interface RpcLog { address: Address; topics: Hex[]; data: Hex; blockNumber: Hex; logIndex: Hex; transactionHash: Hex; transactionIndex: Hex; blockHash: Hex; removed: boolean }
const log = (address: Address, block: number, index: number, topics: Hex[], data: Hex = "0x"): RpcLog => ({
  address, topics, data, blockNumber: `0x${block.toString(16)}`, logIndex: `0x${index.toString(16)}`, transactionHash: `0x${"22".repeat(32)}`,
  transactionIndex: "0x0", blockHash: `0x${block.toString(16).padStart(64, "0")}`, removed: false,
});
const t = (eventName: string, args: Record<string, unknown> = {}) => encodeEventTopics({ abi: ABI, eventName: eventName as any, args: args as any }) as Hex[];
const u64 = { type: "uint64" } as const;
const LOGS: RpcLog[] = [
  log(REGISTRY, 2, 0, t("AssetSet", { token: USDC })),
  // O1 is an outside user: bridged USDC (a mint, not a team transfer), opens V1, deposits twice, withdraws once
  log(FACTORY, 3, 0, t("VaultOpened", { vault: V1, owner: O1 }), encodeAbiParameters([{ type: "bytes32" }], [SALT])),
  log(V1, 3, 1, t("PolicySet", { agent: AGENT }), encodeAbiParameters([u64, u64, u64, { type: "uint16" }], [BigInt(UNTIL), 1n, 1n, 1])),
  log(USDC, 4, 0, t("Transfer", { from: O1, to: V1 }), u256(250_000_000n)),
  log(USDC, 6, 0, t("Transfer", { from: O1, to: V1 }), u256(50_500_000n)),
  log(V1, 9, 0, t("Withdrawn", { token: USDC, to: O1 }), u256(100_000_000n)),
  log(V1, 10, 0, t("EthWithdrawn", { to: O1 }), u256(10n ** 16n)),
  // O2 got its USDC from a team wallet on chain: team-funded, left out with its vault, deposit and withdrawal
  log(USDC, 5, 0, t("Transfer", { from: TEAM, to: O2 }), u256(1_000_000_000n)),
  log(FACTORY, 12, 0, t("VaultOpened", { vault: V2, owner: O2 }), encodeAbiParameters([{ type: "bytes32" }], [SALT])),
  log(USDC, 13, 0, t("Transfer", { from: O2, to: V2 }), u256(1_000_000_000n)),
  log(V2, 14, 0, t("Withdrawn", { token: USDC, to: O2 }), u256(1_000_000_000n)),
  // O3 is in the funding map (gas sent by the team funder): left out too
  log(FACTORY, 21, 0, t("VaultOpened", { vault: V3, owner: O3 }), encodeAbiParameters([{ type: "bytes32" }], [SALT])),
  log(USDC, 22, 0, t("Transfer", { from: O3, to: V3 }), u256(7_000_000n)),
  // a team wallet seeding an outside vault is not outside money
  log(USDC, 23, 0, t("Transfer", { from: TEAM, to: V1 }), u256(5_000_000n)),
  // a token that was never listed is not a deposit, and a transfer between strangers is noise
  log(OTHER_TOKEN, 24, 0, t("Transfer", { from: STRANGER, to: V1 }), u256(1n)),
  log(USDC, 25, 0, t("Transfer", { from: STRANGER, to: addr(0x99) }), u256(1n)),
];

const topicMatch = (want: unknown, have: Hex | undefined) =>
  want === null || want === undefined ? true : Array.isArray(want) ? want.map((x) => String(x).toLowerCase()).includes(String(have).toLowerCase()) : String(want).toLowerCase() === String(have).toLowerCase();

let rpc: ReturnType<typeof Bun.serve>, url = "";
const calls: string[] = [];
let chainIdHex = "0x7a69";
beforeAll(() => {
  rpc = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
    const body = (await req.json()) as any;
    const one = (q: any) => {
      calls.push(q.method);
      if (q.method === "eth_chainId") return { jsonrpc: "2.0", id: q.id, result: chainIdHex };
      if (q.method === "eth_blockNumber") return { jsonrpc: "2.0", id: q.id, result: `0x${HEAD.toString(16)}` };
      if (q.method === "eth_call") {
        const sel = String(q.params?.[0]?.data ?? "").slice(0, 10);
        const to = String(q.params?.[0]?.to ?? "").toLowerCase();
        if (to !== USDC.toLowerCase()) return { jsonrpc: "2.0", id: q.id, error: { code: 3, message: "execution reverted" } };
        if (sel === "0x313ce567") return { jsonrpc: "2.0", id: q.id, result: u256(6n) };
        if (sel === "0x95d89b41") return { jsonrpc: "2.0", id: q.id, result: encodeAbiParameters([{ type: "string" }], ["USDC"]) };
        return { jsonrpc: "2.0", id: q.id, error: { code: 3, message: "execution reverted" } };
      }
      if (q.method === "eth_getLogs") {
        const f = q.params[0];
        const from = Number(BigInt(f.fromBlock)), to = Number(BigInt(f.toBlock));
        const addrs = (Array.isArray(f.address) ? f.address : [f.address]).map((a: string) => a.toLowerCase());
        const ts: unknown[] = f.topics ?? [];
        const result = LOGS.filter((l) => addrs.includes(l.address.toLowerCase()) && ts.every((w, i) => topicMatch(w, l.topics[i]))
          && Number(BigInt(l.blockNumber)) >= from && Number(BigInt(l.blockNumber)) <= to);
        return { jsonrpc: "2.0", id: q.id, result };
      }
      return { jsonrpc: "2.0", id: q.id, error: { code: -32601, message: "method not allowed in this test" } };
    };
    return Response.json(Array.isArray(body) ? body.map(one) : one(body));
  } });
  url = `http://127.0.0.1:${rpc.port}`;
});
afterAll(() => { rpc?.stop(true); });

const low = (s: string) => s.toLowerCase();

describe("deploy record and funding map", () => {
  test("the deploy record gives the factory, registry, router and the first block; a record without a factory stops", () => {
    const rec = parseDeployRecord(JSON.stringify({ chainId: 31337, addresses: { AgentVaultFactory: FACTORY, AgentRegistry: REGISTRY, SubscriptionRouter: addr(0xabc) }, blocks: { AgentRegistry: 5, AgentVaultFactory: 6 } }));
    expect(rec).toEqual({ chainId: 31337, factory: FACTORY, registry: REGISTRY, router: addr(0xabc), fromBlock: 5n });
    expect(() => parseDeployRecord(JSON.stringify({ chainId: 1, addresses: {} }))).toThrow("no AgentVaultFactory in the deploy record");
    expect(() => parseDeployRecord("not json")).toThrow("deploy record is not JSON");
  });

  test("funding map: '<from> <to> [note]' lines; every 'to' is team-funded, every address 'from' is a team wallet", () => {
    const m = parseFundingMap(`# team funding, never committed\n${FUNDER} ${O3} gas for the demo wallet\nops ${addr(0x0e)}\n\nbad line here\n`);
    expect(m.funders).toEqual([low(FUNDER)]);
    expect(m.funded).toEqual([low(O3), low(addr(0x0e))]);
    expect(m.skipped).toBe(1);
  });

  test("whoIsTeam: team wallets, map funders and the receivers of on-chain team transfers", () => {
    const w = whoIsTeam([low(TEAM)], { funders: [low(FUNDER)], funded: [low(O3)], skipped: 0 }, [{ token: low(USDC), from: low(TEAM), to: low(O2), amount: 1n, block: 5 }]);
    expect(w.team.sort()).toEqual([low(FUNDER), low(TEAM)].sort());
    expect(w.teamFunded.sort()).toEqual([low(O2), low(O3)].sort());
  });
});

describe("readFlows: listed tokens, deposits, withdrawals and team transfers from the chain", () => {
  test("reads only with eth_chainId, eth_blockNumber, eth_getLogs and eth_call, in block chunks", async () => {
    calls.length = 0; chainIdHex = "0x7a69";
    const f = await readFlows(url, 31337, REGISTRY, [V1, V2, V3], [TEAM], 0n, 10n);
    expect(f.tokens).toEqual([{ address: low(USDC), symbol: "USDC", decimals: 6 }]);
    expect(f.deposits.map((d) => [d.from, d.to, d.amount, d.block])).toEqual([
      [low(O1), low(V1), 250_000_000n, 4], [low(O1), low(V1), 50_500_000n, 6], [low(O2), low(V2), 1_000_000_000n, 13],
      [low(O3), low(V3), 7_000_000n, 22], [low(TEAM), low(V1), 5_000_000n, 23],
    ]);
    expect(f.withdrawals.map((w) => [w.vault, w.token, w.amount])).toEqual([
      [low(V1), low(USDC), 100_000_000n], [low(V1), "native", 10n ** 16n], [low(V2), low(USDC), 1_000_000_000n],
    ]);
    expect(f.teamOut.map((x) => [x.from, x.to])).toEqual([[low(TEAM), low(O2)], [low(TEAM), low(V1)]]);
    expect(new Set(calls)).toEqual(new Set(["eth_chainId", "eth_blockNumber", "eth_getLogs", "eth_call"]));
  });

  test("refuses an RPC for another chain before any log read", async () => {
    calls.length = 0; chainIdHex = "0x1";
    await expect(readFlows(url, 31337, REGISTRY, [V1], [], 0n, 10n)).rejects.toThrow("rpc chain id 1, want 31337");
    expect(calls).not.toContain("eth_getLogs");
    chainIdHex = "0x7a69";
  });
});

describe("countFlows: outside money only", () => {
  test("deposits and withdrawals of team and team-funded vaults are left out, and so is team money into outside vaults", async () => {
    const f = await readFlows(url, 31337, REGISTRY, [V1, V2, V3], [TEAM], 0n, 100n);
    const opened = [{ vault: V1, owner: O1, block: 3 }, { vault: V2, owner: O2, block: 12 }, { vault: V3, owner: O3, block: 21 }];
    const c = countFlows(f, opened, new Set([low(TEAM)]), new Set([low(O2), low(O3)]));
    expect(c.deposits).toBe(2);
    expect(c.depositVaults).toBe(1);
    expect(c.depositors).toBe(1);
    expect(c.depositIn).toEqual({ USDC: "300.5" });
    expect(c.withdrawals).toBe(2);
    expect(c.withdrawVaults).toBe(1);
    expect(c.withdrawnOut).toEqual({ USDC: "100", HYPE: "0.01" });
    expect(c.leftOut).toBe(4); // O2 deposit + withdrawal, O3 deposit, team seed into V1
  });
});

describe("countMcp: calls to the public MCP server from the access log", () => {
  const line = (ip: string, method: string, uri: string, status: number, ts = 1_796_230_000) =>
    JSON.stringify({ ts, request: { client_ip: ip, method, uri, headers: { "User-Agent": ["mcp-client/2.1"] } }, status });
  test("POST /mcp are calls; GET /mcp is the landing page; our own IPs and lines before --since are left out", () => {
    const lines = [
      line("203.0.113.5", "POST", "/mcp", 200), line("203.0.113.5", "POST", "/mcp", 200), line("198.51.100.7", "POST", "/mcp", 403),
      line("198.51.100.7", "GET", "/mcp", 200), line("192.0.2.1", "POST", "/mcp", 200), line("203.0.113.9", "POST", "/mcp", 200, 1_700_000_000),
      line("203.0.113.5", "GET", "/v1/epochs/latest", 200), "garbage", "",
    ];
    const c = countMcp(lines, { ownIps: ["192.0.2.1"], teamWallets: [], teamChats: [] }, Date.parse("2026-12-01T00:00:00Z"));
    expect(c).toEqual({ calls: 3, callers: 2, ok: 2, refused: 1, pageViews: 1, ownLeftOut: 1 });
  });
});

describe("runway: gas per bot wallet from logged balance reads", () => {
  const wallets = parseWallets(`# role address planned-per-day\nrelayer ${addr(0x1e1)} 0.05\nops ${addr(0x0e)}\nreporter ${addr(0x3e)} 0.01\nbad 0x12\n`);
  test("wallets file: role, address and planned burn; junk lines skipped", () => {
    expect(wallets).toEqual([
      { role: "relayer", address: low(addr(0x1e1)), plan: 0.05 }, { role: "ops", address: low(addr(0x0e)), plan: null }, { role: "reporter", address: low(addr(0x3e)), plan: 0.01 },
    ]);
  });
  test("measured from two readings at least minHours apart; topped up; planned; never read", () => {
    const now = 1_764_700_000;
    const readings = parseReadings([
      `${now - 86_400}\t${low(addr(0x1e1))}\t1.000000\t10`, `${now - 600}\t${low(addr(0x1e1))}\t0.900000\t40`,
      `${now - 86_400}\t${low(addr(0x0e))}\t0.100000\t1`, `${now - 300}\t${low(addr(0x0e))}\t0.500000\t1`,
      "junk line",
    ].join("\n"));
    const r = runway(wallets, readings, now, 1, 10);
    expect(r[0]).toMatchObject({ role: "relayer", hype: 0.9, kind: "measured", low: true }); // 8.9 days, under the 10-day line
    expect(r[0].burnPerDay!).toBeCloseTo(0.1 / ((86_400 - 600) / 86_400), 6);
    expect(r[0].days!).toBeCloseTo(0.9 / r[0].burnPerDay!, 6);
    expect(r[1]).toMatchObject({ role: "ops", hype: 0.5, burnPerDay: null, days: null, kind: "topped-up" });
    expect(r[2]).toMatchObject({ role: "reporter", hype: null, kind: "no-reading" });
    const planned = runway([{ role: "relayer", address: low(addr(0x1e1)), plan: 0.5 }], parseReadings(`${now - 60}\t${low(addr(0x1e1))}\t2\t1`), now, 1, 10);
    expect(planned[0]).toMatchObject({ kind: "planned", burnPerDay: 0.5, days: 4, low: true });
    expect([dayText(4), dayText(999), dayText(413_067_381)]).toEqual(["4.0", "999.0", ">999"]);
  });
});

const sample = (): LaunchReport => ({
  title: "Subrosa usage", window: "since 2026-12-02T15:00Z", now: "2026-12-02T20:00Z", chain: "Elysium fork (31337)",
  leftOut: "2 own IPs, 3 team wallets, 2 team-funded wallets, 0 team chats",
  six: ["1. Visitors: about 4.", "2. Users: 1 outside wallet own a vault.", "3. Vaults: 1.", "4. Agents: 1.", "5. Trades: 0.", "6. Relayed: 0."],
  users: 1, vaultsOpened: 1, agentsApproved: 1,
  flows: { deposits: 2, depositVaults: 1, depositors: 1, depositIn: { USDC: "300.5" }, withdrawals: 2, withdrawVaults: 1, withdrawnOut: { USDC: "100" }, leftOut: 4 },
  mcp: { missing: "no --mcp-log given (the box's MCP log is read after launch)" },
  site: { missing: "no site analytics wired yet" },
  runway: [{ role: "relayer", address: addr(0x1e1), hype: 0.9, burnPerDay: 0.1, days: 9, kind: "measured", basis: "measured over 23.8 h", low: true }],
  notes: ["NOTE: a note."],
});

describe("zones: every time in UTC, the team's zone and the owner's (crypto-launch-day#1), the same text as release.py", () => {
  test("winter (EST), summer (EDT, DST checked) and a time that is the day before in New York", () => {
    expect(zones("2026-12-01T15:00:00Z")).toBe("15:00 UTC Tue Dec 1 (18:00 MSK, 10:00 AM EST Tue Dec 1)");
    expect(zones("2026-07-01T15:00:00Z")).toBe("15:00 UTC Wed Jul 1 (18:00 MSK, 11:00 AM EDT Wed Jul 1)");
    expect(zones("2026-12-02T03:30:00Z")).toBe("03:30 UTC Wed Dec 2 (06:30 MSK, 10:30 PM EST Tue Dec 1)");
    // US DST ends 2026-11-01 at 2 AM EDT (06:00 UTC): 1:30 AM happens twice, once on each side
    expect(zones("2026-11-01T05:30:00Z")).toBe("05:30 UTC Sun Nov 1 (08:30 MSK, 1:30 AM EDT Sun Nov 1)");
    expect(zones("2026-11-01T06:30:00Z")).toBe("06:30 UTC Sun Nov 1 (09:30 MSK, 1:30 AM EST Sun Nov 1)");
  });
});

describe("renderMarkdown and renderTelegram", () => {
  test("markdown names every source, says unknowns with the reason and flags a low wallet", () => {
    const md = renderMarkdown(sample());
    expect(md).toContain("# Subrosa usage");
    expect(md).toContain("Outside users (on chain, not team-funded): 1");
    expect(md).toContain("Deposits: 2 into 1 vault from 1 wallet (USDC 300.5)");
    expect(md).toContain("Withdrawals: 2 from 1 vault (USDC 100)");
    expect(md).toContain("MCP calls: unknown (no --mcp-log given");
    expect(md).toContain("Site visitors: unknown (no site analytics wired yet)");
    expect(md).toMatch(/\| relayer \| 0x0000\.\.\.01e1 \| 0\.900000 \| 0\.100000 \| 9\.0 LOW \|/);
    expect(md).not.toContain("\u2014");
  });
  test("telegram draft: plain text under 3,800 characters even with long inputs, marked as a draft", () => {
    const tg = renderTelegram(sample());
    expect(tg.length).toBeLessThanOrEqual(TELEGRAM_MAX);
    expect(TELEGRAM_MAX).toBe(3800);
    expect(tg).toContain("Outside users: 1");
    expect(tg).toContain("Gas: relayer 9.0 days (LOW)");
    expect(tg).not.toContain("\u2014");
    const big = sample();
    big.notes = Array.from({ length: 400 }, (_, i) => `NOTE: long note number ${i} ${"x".repeat(40)}`);
    const one = (sample().runway as WalletRunway[])[0];
    big.runway = Array.from({ length: 200 }, (_, i) => ({ ...one, role: `bot${i}` }));
    const long = renderTelegram(big);
    expect(long.length).toBeLessThanOrEqual(TELEGRAM_MAX);
    expect(long).toContain("(cut to fit");
  });
});

describe("main: the launch report end to end on the mock chain", () => {
  test("--deployments, --funding-map, --wallets, --readings, --md and --telegram write both drafts; team-funded owners left out", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "subrosa-usage-"));
    const dep = path.join(dir, "31337.json"), map = path.join(dir, "funding.txt"), wal = path.join(dir, "wallets.txt"), rd = path.join(dir, "readings.tsv");
    fs.writeFileSync(dep, JSON.stringify({ chainId: 31337, addresses: { AgentVaultFactory: FACTORY, AgentRegistry: REGISTRY }, blocks: { AgentRegistry: 1, AgentVaultFactory: 1 } }));
    fs.writeFileSync(map, `${FUNDER} ${O3} gas\n`);
    fs.writeFileSync(wal, `relayer ${addr(0x1e1)} 0.05\n`);
    const now = Math.floor(Date.now() / 1000);
    fs.writeFileSync(rd, `${now - 7200}\t${low(addr(0x1e1))}\t1.0\t1\n${now - 60}\t${low(addr(0x1e1))}\t0.99\t3\n`);
    const md = path.join(dir, "out", "report.md"), tg = path.join(dir, "out", "telegram.txt");
    const { lines: out, drafts } = await run(["--deployments", dep, "--funding-map", map, "--wallets", wal, "--readings", rd, "--md", md, "--telegram", tg],
      { USAGE_RPC_URL: url, USAGE_TEAM_WALLETS: TEAM, USAGE_LOG_CHUNK: "10" });
    expect(out[0]).toContain("2 team wallets, 0 team chats. Team-funded left out: 2.");
    expect(fs.existsSync(md)).toBe(false); // run only reads; the drafts are saved by the caller
    expect(saveDrafts(drafts)).toEqual([md, tg]);
    expect(out.find((l) => l.startsWith("3."))).toMatch(/^3\. Vaults: 1 opened by outside wallets/);
    expect(out).toContain("Deposits: 2 into 1 vault from 1 wallet (USDC 300.5); team and team-funded left out: 4.");
    const mdText = fs.readFileSync(md, "utf8"), tgText = fs.readFileSync(tg, "utf8");
    expect(mdText).toContain("Outside users (on chain, not team-funded): 1");
    expect(mdText).toContain("2 team wallets, 0 team chats, 2 team-funded wallets");
    expect(mdText).toMatch(/read \d{2}:\d{2} UTC \w{3} \w{3} \d{1,2} \(\d{2}:\d{2} MSK, \d{1,2}:\d{2} [AP]M E[SD]T /);
    expect(mdText).toContain("| relayer |");
    expect(tgText.length).toBeLessThanOrEqual(TELEGRAM_MAX);
    expect(tgText).toContain("Withdrawals: 2");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("without a deploy record or RPC the new lines say unknown with the reason", async () => {
    const since = await main(["--since", "2026-12-02T00:00:00Z", "--from-block", "3"], { USAGE_RPC_URL: url, USAGE_CHAIN_ID: "31337", USAGE_FACTORY: FACTORY, USAGE_REGISTRY: REGISTRY });
    expect(since).toContain("NOTE: chain counts run from block 3 (the deploy record or --from-block), not from --since.");
    const out = await main([], {});
    expect(out).toContain("Deposits: unknown (USAGE_RPC_URL not set).");
    expect(out).toContain("MCP: unknown (no --mcp-log given; the box's MCP log is read after launch).");
    expect(out).toContain("Gas runway: unknown (no --wallets file given).");
  });
});
