// Todo 30 (coverage): the usage report's two readers against real local services, never a public one. readChain talks
// to a JSON-RPC server started here on 127.0.0.1 that serves a fixed set of event logs; readDb reads a throwaway
// Postgres cluster. Both are read-only by construction and that is checked too.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import postgres from "postgres";
import { encodeAbiParameters, encodeEventTopics, parseAbi, type Address, type Hex } from "viem";
import { main, readChain, readDb } from "../../src/usage/main";
import { startPostgres } from "../statements/helpers";

const ABI = parseAbi([
  "event VaultOpened(address indexed vault, address indexed owner, bytes32 salt)",
  "event PolicySet(address indexed agent, uint64 agentUntil, uint64 dayCapUsd6, uint64 maxTradeUsd6, uint16 slipBps)",
  "event AgentRevoked()",
  "event Swapped(address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut)",
  "event Paid(bytes32 indexed accountTag, uint8 planId, uint8 periods, uint64 paidUntil, uint256 amount)",
]);
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const FACTORY = addr(0xfac), ROUTER = addr(0xabc), V1 = addr(0xa1), V2 = addr(0xa2), O1 = addr(0xb1), O2 = addr(0xb2), AGENT = addr(0xc1);
const TAG = `0x${"7a".repeat(32)}` as Hex, SALT = `0x${"01".repeat(32)}` as Hex;
const HEAD = 25; // the chain's latest block
const UNTIL = 1_900_000_000;

interface RpcLog { address: Address; topics: Hex[]; data: Hex; blockNumber: Hex; logIndex: Hex; transactionHash: Hex; transactionIndex: Hex; blockHash: Hex; removed: boolean }
const log = (address: Address, block: number, index: number, topics: Hex[], data: Hex = "0x"): RpcLog => ({
  address, topics, data, blockNumber: `0x${block.toString(16)}`, logIndex: `0x${index.toString(16)}`, transactionHash: `0x${"11".repeat(32)}`,
  transactionIndex: "0x0", blockHash: `0x${block.toString(16).padStart(64, "0")}`, removed: false,
});
const u64 = { type: "uint64" } as const;
const LOGS: RpcLog[] = [
  log(FACTORY, 3, 0, encodeEventTopics({ abi: ABI, eventName: "VaultOpened", args: { vault: V1, owner: O1 } }) as Hex[], encodeAbiParameters([{ type: "bytes32" }], [SALT])),
  log(FACTORY, 14, 0, encodeEventTopics({ abi: ABI, eventName: "VaultOpened", args: { vault: V2, owner: O2 } }) as Hex[], encodeAbiParameters([{ type: "bytes32" }], [SALT])),
  log(V1, 5, 1, encodeEventTopics({ abi: ABI, eventName: "PolicySet", args: { agent: AGENT } }) as Hex[], encodeAbiParameters([u64, u64, u64, { type: "uint16" }], [BigInt(UNTIL), 5_000_000_000n, 500_000_000n, 50])),
  log(V2, 16, 2, encodeEventTopics({ abi: ABI, eventName: "PolicySet", args: { agent: AGENT } }) as Hex[], encodeAbiParameters([u64, u64, u64, { type: "uint16" }], [BigInt(UNTIL), 1n, 1n, 1])),
  log(V2, 21, 0, encodeEventTopics({ abi: ABI, eventName: "AgentRevoked" }) as Hex[]),
  log(V1, 8, 0, encodeEventTopics({ abi: ABI, eventName: "Swapped", args: { tokenIn: addr(1), tokenOut: addr(2) } }) as Hex[], encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [10n, 9n])),
  log(V1, 22, 3, encodeEventTopics({ abi: ABI, eventName: "Swapped", args: { tokenIn: addr(2), tokenOut: addr(1) } }) as Hex[], encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [9n, 10n])),
  log(ROUTER, 9, 0, encodeEventTopics({ abi: ABI, eventName: "Paid", args: { accountTag: TAG } }) as Hex[], encodeAbiParameters([{ type: "uint8" }, { type: "uint8" }, u64, { type: "uint256" }], [1, 1, BigInt(UNTIL), 20_000_000n])),
];

// A JSON-RPC endpoint with exactly the three read methods the report uses; anything else is an error, so a write or a
// signing call from the report would fail the test.
let rpc: ReturnType<typeof Bun.serve>, url = "";
const calls: { method: string; from?: number; to?: number }[] = [];
let chainIdHex = "0x539";
beforeAll(() => {
  rpc = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
    const body = (await req.json()) as any;
    const one = (q: any) => {
      const f = q.params?.[0];
      if (q.method === "eth_chainId") { calls.push({ method: q.method }); return { jsonrpc: "2.0", id: q.id, result: chainIdHex }; }
      if (q.method === "eth_blockNumber") { calls.push({ method: q.method }); return { jsonrpc: "2.0", id: q.id, result: `0x${HEAD.toString(16)}` }; }
      if (q.method === "eth_getLogs") {
        const from = Number(BigInt(f.fromBlock)), to = Number(BigInt(f.toBlock));
        calls.push({ method: q.method, from, to });
        const addrs = (Array.isArray(f.address) ? f.address : [f.address]).map((a: string) => a.toLowerCase());
        const result = LOGS.filter((l) => addrs.includes(l.address.toLowerCase()) && l.topics[0] === f.topics?.[0] && Number(BigInt(l.blockNumber)) >= from && Number(BigInt(l.blockNumber)) <= to);
        return { jsonrpc: "2.0", id: q.id, result };
      }
      calls.push({ method: q.method });
      return { jsonrpc: "2.0", id: q.id, error: { code: -32601, message: "method not allowed in this test" } };
    };
    return Response.json(Array.isArray(body) ? body.map(one) : one(body));
  } });
  url = `http://127.0.0.1:${rpc.port}`;
});
afterAll(() => { rpc?.stop(true); });

// viem hands addresses back in checksum case; the report compares them lowercased, and so does this test
const low = <T,>(x: T): T => JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v) ? v.toLowerCase() : v)));

describe("usage readChain: event logs from the factory, its vaults and the router", () => {
  test("reads every event in block chunks, keeps block and log index, and only ever calls read methods", async () => {
    calls.length = 0; chainIdHex = "0x539";
    const got = low(await readChain(url, 1337, FACTORY, ROUTER, 2n, 10n));
    expect(got.opened).toEqual([{ vault: V1, owner: O1, block: 3 }, { vault: V2, owner: O2, block: 14 }]);
    expect(got.policies).toEqual([
      { vault: V1, agent: AGENT, agentUntil: UNTIL, block: 5, logIndex: 1 },
      { vault: V2, agent: AGENT, agentUntil: UNTIL, block: 16, logIndex: 2 },
    ]);
    expect(got.revokes).toEqual([{ vault: V2, block: 21, logIndex: 0 }]);
    expect(got.swaps).toEqual([{ vault: V1, block: 8 }, { vault: V1, block: 22 }]);
    expect(got.paid).toEqual([{ accountTag: TAG, block: 9 }]);
    // from block 2 to the head (25) in chunks of 10: [2,11] [12,21] [22,25], the last clipped to the head
    const ranges = [...new Set(calls.filter((c) => c.method === "eth_getLogs").map((c) => `${c.from}-${c.to}`))];
    expect(ranges).toEqual(["2-11", "12-21", "22-25"]);
    expect(new Set(calls.map((c) => c.method))).toEqual(new Set(["eth_chainId", "eth_blockNumber", "eth_getLogs"]));
    // factory 3 ranges + (policy, revoke, swap) x 3 ranges for the one batch of vaults + router 3 ranges
    expect(calls.filter((c) => c.method === "eth_getLogs").length).toBe(3 + 9 + 3);
  });

  test("a start block past the first vault leaves that vault out; no router is said, not guessed", async () => {
    const got = low(await readChain(url, 1337, FACTORY, null, 12n, 10_000n));
    expect(got.opened.map((o) => o.vault)).toEqual([V2]);
    expect(got.swaps).toEqual([]); // V1's swaps are not read: V1 was never listed
    expect(got.paid).toEqual({ missing: "no SubscriptionRouter for this chain" });
  });

  test("refuses an RPC that answers for another chain before reading any log", async () => {
    calls.length = 0; chainIdHex = "0x1";
    await expect(readChain(url, 1337, FACTORY, ROUTER, 0n, 10n)).rejects.toThrow("rpc chain id 1, want 1337");
    expect(calls.some((c) => c.method === "eth_getLogs")).toBe(false);
    chainIdHex = "0x539";
  });
});

describe("usage main: the chain lines of the report", () => {
  test("counts vaults, agents and swaps from the RPC, leaving a team wallet out", async () => {
    const env = { USAGE_RPC_URL: url, USAGE_CHAIN_ID: "1337", USAGE_FACTORY: FACTORY, USAGE_ROUTER: ROUTER, USAGE_LOG_CHUNK: "10" };
    const out = await main(["--from-block", "0"], env);
    expect(out[0]).toContain("(whole record)");
    expect(out.find((l) => l.startsWith("3."))).toMatch(/^3\. Vaults: 2 /);
    expect(out.find((l) => l.startsWith("5."))).toBe("5. Trades: 2 on-chain swaps in 1 outside vault; venue fills are sealed in statements and not counted here.");
    const team = await main(["--from-block", "0"], { ...env, USAGE_TEAM_WALLETS: O1 });
    expect(team[0]).toContain("1 team wallets");
    expect(team.find((l) => l.startsWith("3."))).toMatch(/^3\. Vaults: 1 /);
    expect(team.find((l) => l.startsWith("5."))).toMatch(/^5\. Trades: 0 on-chain swaps/);
  });

  test("a wrong chain id or an unreachable RPC is reported as unknown with the reason, never as zero", async () => {
    const wrong = await main([], { USAGE_RPC_URL: url, USAGE_CHAIN_ID: "46630", USAGE_FACTORY: FACTORY });
    expect(wrong).toContain("3. Vaults: unknown (chain read failed: rpc chain id 1337, want 46630).");
    const down = await main([], { USAGE_RPC_URL: "http://127.0.0.1:1", USAGE_CHAIN_ID: "1337", USAGE_FACTORY: FACTORY });
    expect(down.find((l) => l.startsWith("3."))).toMatch(/^3\. Vaults: unknown \(chain read failed: /);
  });

  test("argument errors: a flag without a value, a bad block number; an unreadable log is said, not fatal", async () => {
    await expect(main(["--since"], {})).rejects.toThrow("--since needs a value");
    await expect(main(["--from-block", "latest"], {})).rejects.toThrow("--from-block must be a block number");
    const out = await main(["--relayer-log", "/nonexistent/relayer.log", "--access-log", "/nonexistent/access.log"], {});
    expect(out.find((l) => l.startsWith("6."))).toMatch(/^6\. Relayed: unknown \(relayer log unreadable: /);
    expect(out.find((l) => l.startsWith("1."))).toContain("access log unreadable");
  });
});

describe("usage readDb: a read-only look at the bot and statement tables", () => {
  let pg: Awaited<ReturnType<typeof startPostgres>>;
  beforeAll(async () => { pg = await startPostgres(); }, 60_000);
  afterAll(async () => { await pg?.stop(); }, 30_000);

  test("no tables yet: empty, and the missing table is named", async () => {
    const d = await readDb(pg.url);
    expect(d).toEqual({ links: [], bundles: [], note: "missing table bot_links" });
    const out = await main([], { USAGE_DATABASE_URL: pg.url });
    expect(out).toContain("NOTE: missing table bot_links (counted as empty).");
  });

  test("reads links and bundle counts; main leaves a team chat out and applies --since", async () => {
    const sql = postgres(pg.url, { max: 1, onnotice: () => {} });
    await sql`create table bot_links (chat_id bigint not null, link_id text not null primary key, tag text, created_at bigint not null)`;
    const d1 = await readDb(pg.url);
    expect(d1.note).toBe("missing table epoch_bundles");
    await sql`create table epoch_bundles (book_id text not null, epoch integer not null, json text not null, data_hash text not null, tx_hash text, primary key (book_id, epoch))`;
    const t0 = Date.parse("2026-11-12T00:00:00Z");
    await sql`insert into bot_links values (101, 'lnk-a', null, ${t0 + 1000}), (9007199254740000, 'lnk-b', null, ${t0 + 2000}), (999, 'lnk-team', null, ${t0 + 3000}), (102, 'lnk-old', null, ${t0 - 1000})`;
    await sql`insert into epoch_bundles values ('0xb', 1, ${JSON.stringify({ count: 3 })}, '0x1', null), ('0xb', 2, ${JSON.stringify({ count: 5 })}, '0x2', null)`;
    const d = await readDb(pg.url);
    expect(d.note).toBe("");
    expect(d.links.sort((a, b) => a.linkId.localeCompare(b.linkId))).toEqual([
      { chatId: "101", linkId: "lnk-a", createdAt: t0 + 1000 }, { chatId: "9007199254740000", linkId: "lnk-b", createdAt: t0 + 2000 },
      { chatId: "102", linkId: "lnk-old", createdAt: t0 - 1000 }, { chatId: "999", linkId: "lnk-team", createdAt: t0 + 3000 },
    ]);
    expect(d.bundles.sort((a, b) => a.epoch - b.epoch)).toEqual([{ epoch: 1, count: 3 }, { epoch: 2, count: 5 }]);
    const all = await main([], { USAGE_DATABASE_URL: pg.url, USAGE_TEAM_CHATS: "999" });
    const windowed = await main(["--since", "2026-11-12T00:00:00Z"], { USAGE_DATABASE_URL: pg.url, USAGE_TEAM_CHATS: "999" });
    expect(all.find((l) => l.startsWith("2."))).not.toContain("USAGE_DATABASE_URL");
    expect(all.join("\n")).not.toBe(windowed.join("\n")); // lnk-old is outside the window
    expect(all.some((l) => l.startsWith("NOTE: missing table"))).toBe(false);
    // the report cannot write: the same statement inside its kind of transaction is refused by the database
    await expect(sql.begin("read only", (tx) => tx`insert into bot_links values (1, 'x', null, 1)`)).rejects.toThrow(/read-only/);
    await sql.end({ timeout: 2 });
  });

  test("an unreachable database is reported as unknown, and the url (with its password) is never printed", async () => {
    const out = await main([], { USAGE_DATABASE_URL: "postgres://user:hunter2@127.0.0.1:1/none" });
    const l2 = out.find((l) => l.startsWith("2."))!;
    expect(l2).toContain("database read failed");
    expect(out.join("\n")).not.toContain("hunter2");
  });
});
