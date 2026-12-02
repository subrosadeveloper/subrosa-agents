// D79 step 3 (Plus claim reader wiring) and audit DRV-L2. The agents and mandate requests take an optional `subSecret`
// (GATE2-M1: the enclave computes tag = keccak256(subSecret); a bare `subTag` is refused); a newcomer's tag rides in
// the HMAC-bound ticket to the activation's plan check and is sealed only once the seat exists; an owner's tag is sealed for its master. Every chain error refuses the opening. The per-tag account sets
// are sealed, so a restart cannot let a plan open more accounts than it allows. claimReaderFromEnv builds the same
// reader for the enclave's plan gate and the statements weekly gate (AV2-I4).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { encodeAbiParameters, keccak256, pad, toEventSelector, toHex, type Hex } from "viem";
import { brand } from "../../../sdk/src/brands/active";
import type { Payment } from "../../../sdk/src/subscription";
import { claimReaderFromEnv, ClaimsConfigError } from "../../src/enclave/claims-env";
import { parseBody } from "../../src/enclave/schema";
import { MemorySealer } from "../../src/enclave/sealer";
import { chainClaimReader, planGate, sealedTagBook, SUB_TAG_PREFIX, weeklyGate } from "../../src/enclave/subscription";
import { TEMPLATE_IDS } from "../../src/mandate/parse";
import { api, makeEnv, newUser, onboard, owned } from "./helpers";

const NOW = Date.UTC(2026, 11, 1);
const PAYER = "0x00000000000000000000000000000000000000a1";
const PLUS_SECRET = keccak256(toHex("subscription-secret/v1 plus")), SOLO_SECRET = keccak256(toHex("subscription-secret/v1 solo")), NONE_SECRET = keccak256(toHex("subscription-secret/v1 none"));
const PLUS_TAG = keccak256(PLUS_SECRET), SOLO_TAG = keccak256(SOLO_SECRET), NONE_TAG = keccak256(NONE_SECRET);
const paid = (planId: number): Payment => ({ planId, paidUntil: Math.floor(Date.UTC(2027, 0, 1) / 1000), payer: PAYER });
/** A fake chain: Plus and Solo tags have payments; `down.on` = every read throws (an RPC error). */
const down = { on: false };
const chain = async (tag: Hex): Promise<Payment[]> => {
  if (down.on) throw new Error("rpc down");
  return tag === PLUS_TAG ? [paid(2)] : tag === SOLO_TAG ? [paid(1)] : [];
};
const CUSTOM = { template: "custom", params: { rules: [{ template: "protect", params: { dropPct: 12, coverRatio: 0.4, stocks: ["TSLA"] } }] } };

describe("schema: subSecret (GATE2-M1)", () => {
  const ctx = { nowMs: NOW, network: "testnet" as const };
  test("agents and mandate take an optional 32-byte non-zero secret and yield only its tag; anything else is bad_sub_secret", () => {
    const ok = parseBody("agents", JSON.stringify({ venue: "hl-tradexyz", subSecret: PLUS_SECRET.toUpperCase().replace("0X", "0x") }), ctx);
    expect(ok.ok && ok.value).toEqual({ venue: "hl-tradexyz", subTag: PLUS_TAG });
    expect(JSON.stringify(ok)).not.toContain(PLUS_SECRET.slice(2)); // the secret is dropped at the schema
    const m = parseBody("mandate", JSON.stringify({ ...CUSTOM, subSecret: PLUS_SECRET }), ctx);
    expect(m.ok && m.value.subTag).toBe(PLUS_TAG);
    expect(parseBody("agents", JSON.stringify({ venue: "hl-tradexyz" }), ctx)).toEqual({ ok: true, value: { venue: "hl-tradexyz" } });
    for (const bad of [`0x${"0".repeat(64)}`, "0x12", 7, null, `${PLUS_SECRET}00`, PLUS_SECRET.slice(2)]) {
      expect(parseBody("agents", JSON.stringify({ venue: "hl-tradexyz", subSecret: bad }), ctx)).toMatchObject({ ok: false, error: "bad_sub_secret" });
      expect(parseBody("mandate", JSON.stringify({ template: "quiet-dip", params: {}, subSecret: bad }), ctx)).toMatchObject({ ok: false, error: "bad_sub_secret" });
    }
  });
  test("a bare subTag is refused by name on both routes, valid or not, alone or beside a secret", () => {
    for (const subTag of [PLUS_TAG, `0x${"0".repeat(64)}`, null, 7]) {
      expect(parseBody("agents", JSON.stringify({ venue: "hl-tradexyz", subTag }), ctx)).toMatchObject({ ok: false, error: "sub_tag_refused" });
      expect(parseBody("agents", JSON.stringify({ venue: "hl-tradexyz", subTag, subSecret: PLUS_SECRET }), ctx)).toMatchObject({ ok: false, error: "sub_tag_refused" });
      expect(parseBody("mandate", JSON.stringify({ template: "quiet-dip", params: {}, subTag }), ctx)).toMatchObject({ ok: false, error: "sub_tag_refused" });
    }
  });
});

describe("API: the subscription tag reaches the plan gate", () => {
  async function setup() {
    const env = await makeEnv();
    const tags = sealedTagBook(env.sealer);
    const read = chainClaimReader(tags, chain);
    const app = api(env, undefined, undefined, { plans: planGate(brand.plans, TEMPLATE_IDS, read, env.sealer), tags });
    return { env, tags, app, read };
  }

  test("newcomer with a Plus tag opens; the tag is sealed only after the seat exists", async () => {
    down.on = false;
    const { env, tags, app } = await setup();
    const u = newUser();
    const r = await onboard(app, env, u, "hl-tradexyz", undefined, { subSecret: PLUS_SECRET });
    expect(r.active.status).toBe(200);
    expect(await tags.get(u.address)).toBe(PLUS_TAG);
  });

  test("newcomer refused (no plan, or no tag) seals nothing", async () => {
    down.on = false;
    const { env, tags, app } = await setup();
    const u = newUser(), v = newUser();
    const none = await onboard(app, env, u, "hl-tradexyz", undefined, { subSecret: NONE_SECRET });
    expect(none.active.status).toBe(402);
    expect(((await none.active.json()) as { error: string }).error).toBe("no_plan");
    expect(await env.sealer.has(`${SUB_TAG_PREFIX}${u.address.toLowerCase()}`)).toBe(false);
    const bare = await onboard(app, env, v);
    expect(bare.active.status).toBe(402);
    expect(await tags.get(v.address)).toBeNull();
  });

  test("an RPC error refuses the opening (fail closed)", async () => {
    const { env, app } = await setup();
    down.on = true;
    const r = await onboard(app, env, newUser(), "hl-tradexyz", undefined, { subSecret: PLUS_SECRET });
    down.on = false;
    expect(r.active.status).toBe(402);
    expect(((await r.active.json()) as { error: string }).error).toBe("no_plan");
  });

  test("owner: a custom mandate is Plus; the tag in the mandate request is sealed and read; RPC error refuses", async () => {
    down.on = false;
    const { env, tags, app } = await setup();
    const u = newUser();
    expect((await onboard(app, env, u, "hl-tradexyz", undefined, { subSecret: SOLO_SECRET })).active.status).toBe(200);
    const path = `/v1/masters/${u.address}/mandate`;
    const solo = await owned(app, u.address, "POST", path, CUSTOM);
    expect(solo.status).toBe(402);
    expect(((await solo.json()) as { error: string }).error).toBe("plan_custom_mandate");
    const plus = await owned(app, u.address, "POST", path, { ...CUSTOM, subSecret: PLUS_SECRET });
    expect(plus.status).toBe(200);
    expect(await tags.get(u.address)).toBe(PLUS_TAG);
    down.on = true;
    const off = await owned(app, u.address, "POST", path, CUSTOM);
    down.on = false;
    expect(off.status).toBe(402);
  });
});

describe("DRV-L2: the per-tag account set survives a restart", () => {
  test("gate level: Solo opens one account; after a restart a second account on the same tag is still refused", async () => {
    const sealer = new MemorySealer();
    const read = async () => ({ tag: "solo-user", payments: [paid(1)] });
    const a = "0x".padEnd(42, "1"), b = "0x".padEnd(42, "2");
    const g1 = planGate(brand.plans, TEMPLATE_IDS, read, sealer);
    expect(await g1.gate(a, NOW, { kind: "account" })).toBeNull();
    await g1.commit!(a);
    const g2 = planGate(brand.plans, TEMPLATE_IDS, read, sealer); // the enclave restarted
    expect(await g2.gate(b, NOW, { kind: "account" })).toBe("plan_account_limit");
    expect(await g2.gate(a, NOW, { kind: "account" })).toBeNull(); // the account it already has
  });

  test("an opening that never got its seat does not count, before or after a restart", async () => {
    const sealer = new MemorySealer();
    const read = async () => ({ tag: "solo-user", payments: [paid(1)] });
    const a = "0x".padEnd(42, "1"), b = "0x".padEnd(42, "2");
    const g1 = planGate(brand.plans, TEMPLATE_IDS, read, sealer);
    expect(await g1.gate(a, NOW, { kind: "account" })).toBeNull();
    g1.release!(a); // the venue refused the approval
    expect(await g1.gate(b, NOW, { kind: "account" })).toBeNull();
    const g2 = planGate(brand.plans, TEMPLATE_IDS, read, sealer);
    expect(await g2.gate(a, NOW, { kind: "account" })).toBeNull(); // b was never committed either
  });

  test("API level: a restarted enclave still refuses the over-limit account", async () => {
    down.on = false;
    const env = await makeEnv();
    const tags = sealedTagBook(env.sealer);
    const read = chainClaimReader(tags, chain);
    const app1 = api(env, undefined, undefined, { plans: planGate(brand.plans, TEMPLATE_IDS, read, env.sealer), tags });
    expect((await onboard(app1, env, newUser(), "hl-tradexyz", undefined, { subSecret: SOLO_SECRET })).active.status).toBe(200);
    const app2 = api(env, undefined, undefined, { plans: planGate(brand.plans, TEMPLATE_IDS, read, env.sealer), tags });
    const over = await onboard(app2, env, newUser(), "hl-tradexyz", undefined, { subSecret: SOLO_SECRET });
    expect(over.active.status).toBe(402);
    expect(((await over.active.json()) as { error: string }).error).toBe("plan_account_limit");
  });
});

// ---- claimReaderFromEnv over a JSON-RPC fake (port 4791): the reader both services build ----
const ROUTER = "0x00000000000000000000000000000000000000c1", USDC = "0x00000000000000000000000000000000000000c2";
const PAID_TOPIC = toEventSelector("Paid(bytes32,uint8,uint8,uint64,uint256)"), TRANSFER = toEventSelector("Transfer(address,address,uint256)");
const TX = `0x${"ab".repeat(32)}`, BH = `0x${"cd".repeat(32)}`;
const rpcDown = { on: false };
let server: ReturnType<typeof Bun.serve> | null = null;
beforeAll(() => {
  server = Bun.serve({ port: 4791, hostname: "127.0.0.1", async fetch(req) {
    const q = (await req.json()) as { id: number; method: string; params: any[] };
    if (rpcDown.on) return Response.json({ jsonrpc: "2.0", id: q.id, error: { code: -32000, message: "down" } });
    const log = (address: string, topics: string[], data: string, i: number) => ({ address, topics, data, blockNumber: "0x10", blockHash: BH, transactionHash: TX, transactionIndex: "0x0", logIndex: `0x${i.toString(16)}`, removed: false });
    const paidLog = log(ROUTER, [PAID_TOPIC, PLUS_TAG], encodeAbiParameters([{ type: "uint8" }, { type: "uint8" }, { type: "uint64" }, { type: "uint256" }], [2, 1, BigInt(Math.floor(Date.UTC(2027, 0, 1) / 1000)), 49_000_000n]), 3);
    if (q.method === "eth_getLogs") {
      const want = q.params[0]?.topics?.[1];
      return Response.json({ jsonrpc: "2.0", id: q.id, result: want === PLUS_TAG ? [paidLog] : [] });
    }
    if (q.method === "eth_getTransactionReceipt") {
      return Response.json({ jsonrpc: "2.0", id: q.id, result: { transactionHash: TX, transactionIndex: "0x0", blockHash: BH, blockNumber: "0x10", from: PAYER, to: ROUTER,
        cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: "0x1", contractAddress: null, logsBloom: `0x${"0".repeat(512)}`, status: "0x1", type: "0x2",
        logs: [log(USDC, [TRANSFER, pad(PAYER), pad(ROUTER)], encodeAbiParameters([{ type: "uint256" }], [49_000_000n]), 2), paidLog] } });
    }
    return Response.json({ jsonrpc: "2.0", id: q.id, error: { code: -32601, message: "no" } });
  } });
});
afterAll(() => { server?.stop(true); });

describe("claimReaderFromEnv (enclave plan gate and statements weekly gate)", () => {
  const ENV = { SUBSCRIPTION_RPC_URL: "http://127.0.0.1:4791", SUBSCRIPTION_ROUTER: ROUTER, SUBSCRIPTION_USDC: USDC };
  test("none set = no reader; a partial or malformed set is refused at boot", () => {
    expect(claimReaderFromEnv({}, new MemorySealer())).toBeNull();
    expect(claimReaderFromEnv({ SUBSCRIPTION_RPC_URL: "" }, new MemorySealer())).toBeNull();
    expect(() => claimReaderFromEnv({ SUBSCRIPTION_RPC_URL: ENV.SUBSCRIPTION_RPC_URL }, new MemorySealer())).toThrow(ClaimsConfigError);
    expect(() => claimReaderFromEnv({ ...ENV, SUBSCRIPTION_ROUTER: "0x12" }, new MemorySealer())).toThrow(ClaimsConfigError);
    expect(() => claimReaderFromEnv({ ...ENV, SUBSCRIPTION_FROM_BLOCK: "-1" }, new MemorySealer())).toThrow(ClaimsConfigError);
    expect(() => claimReaderFromEnv({ SUBSCRIPTION_FROM_BLOCK: "5" }, new MemorySealer())).toThrow(ClaimsConfigError);
  });

  test("weekly gate: Plus over the chain is in; no sealed tag, an unpaid tag or an RPC error is out", async () => {
    const sealer = new MemorySealer();
    const c = claimReaderFromEnv(ENV, sealer)!;
    const m = "0x00000000000000000000000000000000000000e5", n = "0x00000000000000000000000000000000000000e6", o = "0x00000000000000000000000000000000000000e7";
    await c.tags.put(m, PLUS_TAG);
    await c.tags.put(o, NONE_TAG);
    const weekly = weeklyGate(brand.plans, c.read);
    expect(await weekly(m, NOW)).toBe(true);
    expect(await weekly(n, NOW)).toBe(false);
    expect(await weekly(o, NOW)).toBe(false);
    rpcDown.on = true;
    expect(await weekly(m, NOW)).toBe(false);
    rpcDown.on = false;
  });

  test("both services build the reader from claims-env (enclave main and statements main)", () => {
    const src = (f: string) => readFileSync(join(import.meta.dir, "../../src", f), "utf8");
    expect(src("enclave/main.ts")).toMatch(/claimReaderFromEnv\(env, sealer\)/);
    expect(src("enclave/main.ts")).toMatch(/planGate\(brand\.plans, TEMPLATE_IDS, claims\.read, sealer\)/);
    expect(src("statements/main.ts")).toMatch(/claimReaderFromEnv\(env, sealer, "reporter"\)/); // D81: tags from the subtags volume
    expect(src("statements/main.ts")).toMatch(/weeklyGate\(brand\.plans, read \?\?/);
  });
});
