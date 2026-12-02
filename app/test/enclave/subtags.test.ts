// D81: weekly Plus tags reach the reporter. The trading enclave seals a seated master's subscription tag and then
// writes the same tag as a plain file (mode 640, temp + rename) in the `subtags` volume; the reporter mounts that
// volume read-only and reads tags from it. A missing, corrupt or zero tag file is no claim (fail closed). The keeper
// has no mount. A newcomer without a seat writes nothing. JSON-RPC fake on port 4811.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeAbiParameters, keccak256, pad, toEventSelector, toHex } from "viem";
import { brand } from "../../../sdk/src/brands/active";
import { claimReaderFromEnv, ClaimsConfigError } from "../../src/enclave/claims-env";
import { MemorySealer } from "../../src/enclave/sealer";
import { planGate, sealedTagBook, weeklyGate } from "../../src/enclave/subscription";
import { fileTagReader, mirroredTagBook, fileTagBook } from "../../src/enclave/subtags";
import { TEMPLATE_IDS } from "../../src/mandate/parse";
import { api, makeEnv, newUser, onboard } from "./helpers";

const APP = join(import.meta.dir, "../..");
const NOW = Date.UTC(2026, 11, 1);
const PAYER = "0x00000000000000000000000000000000000000a1";
const ROUTER = "0x00000000000000000000000000000000000000c1", USDC = "0x00000000000000000000000000000000000000c2";
const PLUS_SECRET = keccak256(toHex("subscription-secret/v1 plus")), NONE_SECRET = keccak256(toHex("subscription-secret/v1 none"));
const PLUS_TAG = keccak256(PLUS_SECRET), NONE_TAG = keccak256(NONE_SECRET); // GATE2-M1: the enclave computes the tag
const PAID_TOPIC = toEventSelector("Paid(bytes32,uint8,uint8,uint64,uint256)"), TRANSFER = toEventSelector("Transfer(address,address,uint256)");
const TX = `0x${"ab".repeat(32)}`, BH = `0x${"cd".repeat(32)}`;
const PORT = 4811;
const ENV = { SUBSCRIPTION_RPC_URL: `http://127.0.0.1:${PORT}`, SUBSCRIPTION_ROUTER: ROUTER, SUBSCRIPTION_USDC: USDC };

let server: ReturnType<typeof Bun.serve> | null = null;
const dirs: string[] = [];
const tagsDir = () => { const d = mkdtempSync(join(tmpdir(), "subtags-")); dirs.push(d); return d; };

beforeAll(() => {
  // a chain where PLUS_TAG paid for plan 2 (Plus) until 2027 and nothing else paid
  server = Bun.serve({ port: PORT, hostname: "127.0.0.1", async fetch(req) {
    const q = (await req.json()) as { id: number; method: string; params: any[] };
    const log = (address: string, topics: string[], data: string, i: number) => ({ address, topics, data, blockNumber: "0x10", blockHash: BH, transactionHash: TX, transactionIndex: "0x0", logIndex: `0x${i.toString(16)}`, removed: false });
    const paidLog = log(ROUTER, [PAID_TOPIC, PLUS_TAG], encodeAbiParameters([{ type: "uint8" }, { type: "uint8" }, { type: "uint64" }, { type: "uint256" }], [2, 1, BigInt(Math.floor(Date.UTC(2027, 0, 1) / 1000)), 49_000_000n]), 3);
    if (q.method === "eth_getLogs") return Response.json({ jsonrpc: "2.0", id: q.id, result: q.params[0]?.topics?.[1] === PLUS_TAG ? [paidLog] : [] });
    if (q.method === "eth_getTransactionReceipt") {
      return Response.json({ jsonrpc: "2.0", id: q.id, result: { transactionHash: TX, transactionIndex: "0x0", blockHash: BH, blockNumber: "0x10", from: PAYER, to: ROUTER,
        cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: "0x1", contractAddress: null, logsBloom: `0x${"0".repeat(512)}`, status: "0x1", type: "0x2",
        logs: [log(USDC, [TRANSFER, pad(PAYER), pad(ROUTER)], encodeAbiParameters([{ type: "uint256" }], [49_000_000n]), 2), paidLog] } });
    }
    return Response.json({ jsonrpc: "2.0", id: q.id, error: { code: -32601, message: "no" } });
  } });
});
afterAll(() => { server?.stop(true); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

/** The trading enclave as main.ts builds it, with the tags volume at `dir`. */
async function enclaveWith(dir: string) {
  const env = await makeEnv();
  const claims = claimReaderFromEnv({ ...ENV, SUBSCRIPTION_TAGS_DIR: dir }, env.sealer)!;
  const app = api(env, undefined, undefined, { plans: planGate(brand.plans, TEMPLATE_IDS, claims.read, env.sealer), tags: claims.tags });
  return { env, app, claims };
}
/** The reporter as statements/main.ts builds it: its own sealer (empty of tags), the volume read-only. */
const reporterWeekly = (dir: string) => weeklyGate(brand.plans, claimReaderFromEnv({ ...ENV, SUBSCRIPTION_TAGS_DIR: dir }, new MemorySealer(), "reporter")!.read);
const fileFor = (dir: string, m: string) => join(dir, m.toLowerCase());

describe("D81: the reporter sees the tags the enclave writes", () => {
  test("a Plus newcomer's tag is sealed, written as a 640 file, and the reporter's weekly check is true", async () => {
    const dir = tagsDir();
    const { env, app } = await enclaveWith(dir);
    const u = newUser();
    expect(await reporterWeekly(dir)(u.address, NOW)).toBe(false); // nothing written yet
    const r = await onboard(app, env, u, "hl-tradexyz", undefined, { subSecret: PLUS_SECRET });
    expect(r.active.status).toBe(200);
    expect(await sealedTagBook(env.sealer).get(u.address)).toBe(PLUS_TAG);
    const f = fileFor(dir, u.address);
    expect(readFileSync(f, "utf8")).toBe(PLUS_TAG);
    expect(lstatSync(f).mode & 0o777).toBe(0o640);
    expect(readdirSync(dir)).toEqual([u.address.toLowerCase()]); // no temp file left behind
    expect(await reporterWeekly(dir)(u.address, NOW)).toBe(true);
  });

  test("a newcomer without a seat writes nothing (refused opening, or an ask never activated)", async () => {
    const dir = tagsDir();
    const { env, app } = await enclaveWith(dir);
    const refused = await onboard(app, env, newUser(), "hl-tradexyz", undefined, { subSecret: NONE_SECRET });
    expect(refused.active.status).toBe(402);
    expect(readdirSync(dir)).toEqual([]);
  });

  test("a tag sealed before the volume existed is copied on the owner's next tagged request (only what is sealed)", async () => {
    const dir = tagsDir();
    const sealer = new MemorySealer();
    const sealed = sealedTagBook(sealer);
    const m = "0x00000000000000000000000000000000000000e5";
    await sealed.put(m, PLUS_TAG);
    const book = mirroredTagBook(sealed, fileTagBook(dir));
    await book.mirror!(m, NONE_TAG); // not the sealed tag: nothing written
    expect(existsSync(fileFor(dir, m))).toBe(false);
    await book.mirror!(m, PLUS_TAG);
    expect(readFileSync(fileFor(dir, m), "utf8")).toBe(PLUS_TAG);
  });

  test("missing, corrupt, zero, padded or symlinked tag files are refused (fail closed)", async () => {
    const dir = tagsDir();
    const weekly = reporterWeekly(dir);
    const reader = fileTagReader(dir);
    const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
    expect(await weekly(addr(1), NOW)).toBe(false); // missing
    writeFileSync(fileFor(dir, addr(2)), "not a tag");
    writeFileSync(fileFor(dir, addr(3)), `0x${"0".repeat(64)}`);
    writeFileSync(fileFor(dir, addr(4)), `${PLUS_TAG}\n`);
    writeFileSync(fileFor(dir, addr(5)), PLUS_TAG.toUpperCase().replace("0X", "0x"));
    writeFileSync(fileFor(dir, addr(6)), `${PLUS_TAG.slice(0, -1)}g`);
    writeFileSync(join(dir, "target"), PLUS_TAG);
    symlinkSync(join(dir, "target"), fileFor(dir, addr(7)));
    for (let i = 2; i <= 7; i++) {
      expect(await reader.get(addr(i))).toBeNull();
      expect(await weekly(addr(i), NOW)).toBe(false);
    }
    expect(await reader.get("0x12")).toBeNull(); // not an address
    writeFileSync(fileFor(dir, addr(8)), PLUS_TAG); // control: a well-formed file is read
    expect(await weekly(addr(8), NOW)).toBe(true);
  });

  test("the reporter never writes, and needs the volume whenever the claim keys are set", async () => {
    const dir = tagsDir();
    await expect(fileTagReader(dir).put("0x00000000000000000000000000000000000000e5", PLUS_TAG)).rejects.toThrow(/read-only/);
    expect(readdirSync(dir)).toEqual([]);
    expect(() => claimReaderFromEnv(ENV, new MemorySealer(), "reporter")).toThrow(ClaimsConfigError);
    expect(() => claimReaderFromEnv({ ...ENV, SUBSCRIPTION_TAGS_DIR: "subtags" }, new MemorySealer())).toThrow(ClaimsConfigError);
    expect(claimReaderFromEnv({}, new MemorySealer(), "reporter")).toBeNull(); // no claim keys: nobody is Plus
    const src = readFileSync(join(APP, "src/statements/main.ts"), "utf8");
    expect(src).toMatch(/claimReaderFromEnv\(env, sealer, "reporter"\)/);
  });
});

describe("D81 compose: subtags is read-write in the enclave, read-only in the reporter, absent from the keeper", () => {
  const compose = (Bun as unknown as { YAML: { parse(s: string): any } }).YAML.parse(readFileSync(join(APP, "compose.yaml"), "utf8"));
  const mounts = (svc: string) => (compose.services[svc].volumes as any[]).filter((v) => v.source === "subtags");

  test("the volume is declared and mounted exactly as D81 says", () => {
    expect(Object.keys(compose.volumes)).toContain("subtags");
    expect(mounts("enclave")).toEqual([{ type: "volume", source: "subtags", target: "/subtags" }]);
    expect(mounts("reporter")).toEqual([{ type: "volume", source: "subtags", target: "/subtags", read_only: true }]);
    expect(mounts("keeper")).toEqual([]);
    expect(compose.services.keeper.environment.SUBSCRIPTION_TAGS_DIR).toBeUndefined();
    for (const svc of ["enclave", "reporter"]) expect(compose.services[svc].environment.SUBSCRIPTION_TAGS_DIR).toBe("/subtags"); // a literal
    // no key store is shared: each container's /data is its own volume
    const data = Object.values(compose.services as Record<string, any>).map((s) => s.volumes.find((v: any) => v.target === "/data").source);
    expect(new Set(data).size).toBe(3);
  });

  test("the image owns the mount point, so a new named volume is writable by uid 1000 (750)", () => {
    const df = readFileSync(join(APP, "Dockerfile"), "utf8");
    expect(df).toMatch(/mkdir -p \/data \/subtags && chown 1000:1000 \/data \/subtags && chmod 700 \/data && chmod 750 \/subtags/);
  });

  test("the measured manifest embeds this compose byte for byte", () => {
    const m = JSON.parse(readFileSync(join(APP, "app-compose.json"), "utf8"));
    expect(m.docker_compose_file).toBe(readFileSync(join(APP, "compose.yaml"), "utf8"));
  });
});
