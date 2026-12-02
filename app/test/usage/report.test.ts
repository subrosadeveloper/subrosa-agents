// Board line 30: usage counts from fixtures only (no network, no database). Own IPs, team wallets and team chats are
// left out; a missing source is said, never guessed.
import { expect, test } from "bun:test";
import fs from "node:fs";
import zlib from "node:zlib";
import os from "node:os";
import path from "node:path";
import { countAccess, countChain, countDb, countRelayer, parseList, sixLines, type ChainLogs, type Exclusions } from "../../src/usage/report";
import { main, readLines } from "../../src/usage/main";

const FX = path.join(import.meta.dir, "fixtures");
const lines = (f: string) => readLines([path.join(FX, f)]);
const since = Date.parse("2026-11-12T00:00:00Z");
const NOW = Date.parse("2026-11-12T12:00:00Z") / 1000;
const ex: Exclusions = { ownIps: ["192.0.2.1"], teamWallets: ["0x00000000000000000000000000000000000000f1"], teamChats: ["999"] };
const chain = (): ChainLogs => JSON.parse(fs.readFileSync(path.join(FX, "chain.json"), "utf8"));
const db = () => JSON.parse(fs.readFileSync(path.join(FX, "db.json"), "utf8"));

test("relayer: mined counted once per request id, by kind; reverted and refused apart; window applied", () => {
  const r = countRelayer(lines("relayer.log"), since);
  expect(r.mined).toEqual({ open: 1, withdraw: 1, revoke: 1 });
  expect(r.reverted).toBe(1);
  expect(r.refused).toEqual({ region: 2, rate: 1 });
  expect(countRelayer(lines("relayer.log"), null).mined.open).toBe(2);
});

test("access: our own services keep no IP, so visitors are unknown; proxy lines give distinct outside IPs", () => {
  const a = countAccess(lines("access.log"), ex, since);
  expect(a).toMatchObject({ requests: 3, withIp: 0, visitors: 0 });
  const p = countAccess(lines("proxy.log"), ex, since);
  expect(p).toMatchObject({ requests: 3, visitors: 3, ownLeftOut: 1 });
});

test("database: team chats left out; latest epoch statement count", () => {
  const d = db();
  expect(countDb(d.links, d.bundles, ex, since)).toEqual({ chats: 2, links: 3, teamLeftOut: 1, latestEpoch: 3, latestStatements: 2 });
});

test("chain: team vaults left out; a revoked agent is not live; swaps only in outside vaults", () => {
  expect(countChain(chain(), ex, NOW)).toEqual({ vaults: 3, owners: 2, teamVaults: 1, agentsSet: 2, agentsLive: 1, swaps: 3, swapVaults: 2, payers: 1 });
  const expired = chain(); expired.policies[0].agentUntil = NOW - 1;
  expect(countChain(expired, ex, NOW).agentsLive).toBe(0);
});

test("six lines on the fixtures", () => {
  const d = db();
  const six = sixLines({ since: "2026-11-12T00:00:00Z", access: countAccess(lines("access.log"), ex, since), relayer: countRelayer(lines("relayer.log"), since), db: countDb(d.links, d.bundles, ex, since), chain: countChain(chain(), ex, NOW) });
  expect(six).toEqual([
    "1. Visitors: unknown (our access logs keep no IP by design); 3 API requests since 2026-11-12T00:00:00Z.",
    "2. Users: 2 outside wallets own a vault; 2 Telegram chats linked 3 accounts (team chats left out: 1); 1 paying account.",
    "3. Vaults: 3 opened by outside wallets (team vaults left out: 1).",
    "4. Agents: 2 vaults set an agent, 1 live now; 2 sealed statements in epoch 3.",
    "5. Trades: 3 on-chain swaps in 2 outside vaults; venue fills are sealed in statements and not counted here.",
    "6. Relayed: 3 txs mined (open 1, withdraw 1, revoke 1), 1 reverted; refused region 2, rate 1.",
  ]);
  const proxy = sixLines({ since: null, access: countAccess(lines("proxy.log"), ex, null), relayer: { missing: "x" }, db: { missing: "x" }, chain: { missing: "x" } });
  expect(proxy[0]).toBe("1. Visitors: about 3 (distinct outside IPs, whole record), 4 API requests; our own IPs left out (requests: 1).");
});

test("main with no database or RPC says unknown and why; reads gzipped logs; refuses bad input", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "usage-"));
  const gz = path.join(tmp, "relayer.log.gz");
  fs.writeFileSync(gz, zlib.gzipSync(fs.readFileSync(path.join(FX, "relayer.log"))));
  const out = await main(["--since", "2026-11-12T00:00:00Z", "--relayer-log", gz, "--access-log", path.join(FX, "access.log")], { USAGE_TEAM_CHATS: "999" });
  expect(out[0]).toContain("Left out: 0 own IPs, 0 team wallets, 1 team chats.");
  expect(out).toContain("3. Vaults: unknown (USAGE_RPC_URL not set).");
  expect(out.find((l) => l.startsWith("2."))).toBe("2. Users: unknown (USAGE_RPC_URL not set); unknown (USAGE_DATABASE_URL not set).");
  expect(out.at(-1)).toBe("6. Relayed: 3 txs mined (open 1, withdraw 1, revoke 1), 1 reverted; refused region 2, rate 1.");
  const noFactory = await main([], { USAGE_RPC_URL: "http://127.0.0.1:1", USAGE_CHAIN_ID: "999999" });
  expect(noFactory).toContain("3. Vaults: unknown (no AgentVaultFactory for chain 999999 in contracts.json).");
  await expect(main(["--since", "yesterday"], {})).rejects.toThrow("ISO UTC");
  await expect(main(["--bogus", "1"], {})).rejects.toThrow("unknown option");
  expect(() => parseList("0x12", "wallet")).toThrow("bad team wallet");
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("the usage module never signs, sends or writes", () => {
  for (const f of ["report.ts", "main.ts", "launch.ts"]) {
    const src = fs.readFileSync(path.join(import.meta.dir, "../../src/usage", f), "utf8");
    expect(src).not.toMatch(/sendTransaction|writeContract|signTransaction|createWalletClient|privateKey|\binsert\b|\bupdate\b|\bdelete\b|writeFileSync/i);
  }
});
