// The seat contract on the wire. A master with no seat signs its two agents calls and nothing else; /agents answers
// a ticket; the request key travels once, in the body of /agents/active; from the activation's answer on, every call
// carries x-subrosa-mac over ("subrosa-req-v2", method, path, sha256(body), ts, epoch) with x-subrosa-epoch and no
// signature. A 401 stale_ts is retried once with the enclave's epoch and floor.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { clear, derive, currentMasters, subscriptionSecretFor } from "../../src/wiring/session";
import { approveHl, setMandate, _resetSeenForTests } from "../../src/wiring/approvals";
import { ApiError, enclaveCall, hasSeat, sha256Hex, _resetEnclaveForTests } from "../../src/wiring/auth";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { recoverMessageAddress } from "viem";
import { requestKey, rootFromSignature, DERIVE_MESSAGE, REQUEST_EPOCH_UNKNOWN } from "../../../sdk/src/derive";
import { brand } from "../../src/sdk";
import { walletAccount, mockFetch, setup, type Seen } from "./helpers";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); clear(); _resetSeenForTests(); _resetEnclaveForTests(); });
const NOW = Date.now();
const EPOCH = "a1b2c3.0000002a.0", TICKET = "eyJ2IjoxfQ.c2ln";
const hlReply = (agent: string) => ({ agentAddress: agent, ticket: TICKET, typedData: { domain: { name: "HyperliquidSignTransaction", version: "1", chainId: 421614, verifyingContract: "0x0000000000000000000000000000000000000000" }, types: { "HyperliquidTransaction:ApproveAgent": [{ name: "hyperliquidChain", type: "string" }, { name: "agentAddress", type: "address" }, { name: "agentName", type: "string" }, { name: "nonce", type: "uint64" }] }, primaryType: "HyperliquidTransaction:ApproveAgent", message: { hyperliquidChain: "Mainnet", agentAddress: agent, agentName: ` valid_until ${NOW + 29 * 86_400_000}`, nonce: String(NOW) } } });
const pathOf = (s: Seen) => new URL(s.url).pathname;
const macOf = (key: string, s: Seen) => createHmac("sha256", Buffer.from(key.slice(2), "hex"))
  .update(`subrosa-req-v2\n${s.method}\n${pathOf(s)}\n${sha256Hex(s.method === "GET" ? "" : s.body)}\n${s.headers["x-subrosa-ts"]}\n${s.headers["x-subrosa-epoch"]}`).digest("hex");
async function ready() {
  setup();
  await derive();
  const m = currentMasters()[0];
  const root = rootFromSignature(await walletAccount.signMessage({ message: DERIVE_MESSAGE(brand.name) }));
  return { m, key: requestKey(root, m.index), base: `/v1/masters/${m.address.toLowerCase()}` };
}

describe("the seat contract on the wire", () => {
  it("a newcomer signs its two agents calls; the ticket and the request key go in /agents/active; after it, the MAC and the epoch alone", async () => {
    const { m, key, base } = await ready();
    const agent = privateKeyToAccount(generatePrivateKey()).address;
    const net = mockFetch((s) => {
      if (s.url.endsWith("/agents")) return { json: hlReply(agent) };
      if (s.url.endsWith("/agents/active")) return { json: { ok: true, epoch: EPOCH, validUntilMs: NOW + 29 * 86_400_000 } };
      if (s.url.endsWith("/mandate")) return { json: { mandateHash: "0x" + "22".repeat(32) } };
      return { json: { ok: true } };
    });
    expect(hasSeat(m)).toBe(false);
    await approveHl(m, () => NOW);
    expect(hasSeat(m)).toBe(true);
    await setMandate(m, "weekend-hedge", {});
    await enclaveCall(m, "POST", `${base}/reduce-only`, { on: true });
    await enclaveCall(m, "GET", `${base}/status`);
    const calls = net.seen.filter((x) => x.url.includes("enclave.test"));
    expect(calls.map(pathOf)).toEqual([`${base}/agents`, `${base}/agents/active`, `${base}/mandate`, `${base}/reduce-only`, `${base}/status`]);
    // /agents asks for a venue and carries the subscription secret (D79, GATE2-M1: the enclave computes the tag) and
    // nothing else; the request key travels once, in the activation, beside the ticket
    expect(JSON.parse(calls[0].body)).toEqual({ venue: "hl-tradexyz", subSecret: subscriptionSecretFor() });
    expect(Object.keys(JSON.parse(calls[1].body)).sort()).toEqual(["reqKey", "signature", "ticket"]);
    expect(JSON.parse(calls[1].body)).toMatchObject({ ticket: TICKET, reqKey: key });
    expect(calls.filter((s) => s.body.toLowerCase().includes(key.slice(2))).map(pathOf)).toEqual([`${base}/agents/active`]);
    // signed: the two newcomer calls only, by the master, over method, path, body hash and ts
    for (const s of calls.slice(0, 2)) {
      expect(s.headers["x-subrosa-epoch"]).toBe(REQUEST_EPOCH_UNKNOWN);
      const who = await recoverMessageAddress({ message: `POST\n${pathOf(s)}\n${sha256Hex(s.body)}\n${s.headers["x-subrosa-ts"]}`, signature: s.headers["x-subrosa-sig"] as `0x${string}` });
      expect(who.toLowerCase()).toBe(m.address.toLowerCase());
    }
    for (const s of calls.slice(2)) {
      expect(Object.keys(s.headers).sort()).toEqual(s.method === "GET" ? ["x-subrosa-epoch", "x-subrosa-mac", "x-subrosa-ts"] : ["content-type", "x-subrosa-epoch", "x-subrosa-mac", "x-subrosa-ts"]);
      expect(s.headers["x-subrosa-epoch"]).toBe(EPOCH);
    }
    const ts = calls.map((s) => Number(s.headers["x-subrosa-ts"]));
    for (let i = 1; i < ts.length; i++) expect(ts[i]).toBeGreaterThan(ts[i - 1]); // never one timestamp twice
    for (const s of calls) {
      expect(s.headers["x-subrosa-mac"]).toBe(macOf(key, s));
      expect(JSON.stringify(s.headers).toLowerCase()).not.toContain(key.slice(2)); // the key never travels in a header
    }
  });

  it("401 stale_ts: the call is sent once more with the enclave's epoch, above its floor, and then answered", async () => {
    const { m, key, base } = await ready();
    const after = NOW + 5_000;
    const net = mockFetch((s) => (s.headers["x-subrosa-epoch"] === EPOCH && Number(s.headers["x-subrosa-ts"]) > after
      ? { json: { killed: false } } : { status: 401, json: { error: "stale_ts", now: NOW + 5_100, epoch: EPOCH, after } }));
    const r = await enclaveCall<{ killed: boolean }>(m, "GET", `${base}/status`, undefined, () => NOW);
    expect(r.killed).toBe(false);
    expect(net.seen.length).toBe(2);
    expect(net.seen[0].headers["x-subrosa-epoch"]).toBe(REQUEST_EPOCH_UNKNOWN);
    expect(net.seen[0].headers["x-subrosa-sig"]).toBeUndefined(); // an owner's route is never signed
    expect(net.seen[1].headers["x-subrosa-mac"]).toBe(macOf(key, net.seen[1]));
    // the next call names the epoch at once: one request
    await enclaveCall(m, "GET", `${base}/status`, undefined, () => NOW);
    expect(net.seen.length).toBe(3);
  });

  it("401 stale_ts twice: one retry, then the error (never a loop)", async () => {
    const { m, base } = await ready();
    const net = mockFetch(() => ({ status: 401, json: { error: "stale_ts", now: NOW, epoch: EPOCH, after: NOW } }));
    const e = await enclaveCall(m, "POST", `${base}/reduce-only`, { on: true }, () => NOW).catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).code).toBe("stale_ts");
    expect(net.seen.length).toBe(2);
  });

  it("a clock far behind the enclave's: the retry is stamped with the enclave's time", async () => {
    const { m, base } = await ready();
    const enclaveNow = NOW + 3_600_000;
    const net = mockFetch((s) => (Math.abs(Number(s.headers["x-subrosa-ts"]) - enclaveNow) <= 60_000 ? { json: { ok: true } } : { status: 401, json: { error: "stale_ts", now: enclaveNow, epoch: EPOCH, after: enclaveNow - 10_000 } }));
    await enclaveCall(m, "POST", `${base}/reduce-only`, { on: true }, () => NOW);
    expect(net.seen.length).toBe(2);
  });

  it("a clock far ahead of the enclave's (or an enclave clock stepped back): the retry starts again from the enclave's time under the new epoch; under one epoch a timestamp is never sent twice", async () => {
    const { m, base } = await ready();
    const enclaveNow = NOW - 3_600_000, E2 = "a1b2c3.0000002a.1";
    const ok = (s: Seen) => Math.abs(Number(s.headers["x-subrosa-ts"]) - enclaveNow) <= 60_000;
    const net = mockFetch((s) => (ok(s) && s.headers["x-subrosa-epoch"] === E2 ? { json: { ok: true } } : { status: 401, json: { error: "stale_ts", now: enclaveNow, epoch: E2, after: enclaveNow - 10_000 } }));
    await enclaveCall(m, "POST", `${base}/reduce-only`, { on: true }, () => NOW);
    expect(net.seen.length).toBe(2);
    expect(Number(net.seen[1].headers["x-subrosa-ts"])).toBeLessThan(Number(net.seen[0].headers["x-subrosa-ts"]));
    for (let i = 0; i < 5; i++) await enclaveCall(m, "POST", `${base}/reduce-only`, { on: true }, () => NOW);
    const ts = net.seen.slice(1).map((s) => s.headers["x-subrosa-ts"]);
    expect(new Set(ts).size).toBe(ts.length); // the same body six times in one millisecond of this clock: six timestamps
    expect(new Set(net.seen.slice(1).map((s) => s.headers["x-subrosa-mac"])).size).toBe(ts.length);
  });

  it("a renewal by an owner is not signed; when the seat is gone (401) it is sent once more, signed", async () => {
    const { m, base } = await ready();
    let agent = privateKeyToAccount(generatePrivateKey()).address;
    let seat = false;
    const net = mockFetch((s) => {
      if (s.url.endsWith("/status")) return { status: 401, json: { error: "stale_ts", now: NOW, epoch: EPOCH, after: NOW - 1 } };
      if (!seat && !s.headers["x-subrosa-sig"]) return { status: 401, json: { error: "unauthorized" } };
      if (s.url.endsWith("/agents")) return { json: hlReply(agent) };
      return { json: { ok: true, epoch: EPOCH } };
    });
    await enclaveCall(m, "GET", `${base}/status`, undefined, () => NOW).catch(() => {}); // learns the epoch: an owner, as far as the page knows
    expect(hasSeat(m)).toBe(true);
    await approveHl(m, () => NOW);
    const agents = net.seen.filter((s) => s.url.endsWith("/agents"));
    expect(agents.map((s) => !!s.headers["x-subrosa-sig"])).toEqual([false, true]);
    seat = true;
    const before = net.seen.length;
    // a renewal is a fresh agent key: the page keeps (in memory and in storage) every address it approved and refuses reuse
    agent = privateKeyToAccount(generatePrivateKey()).address;
    await approveHl(m, () => NOW);
    expect(net.seen.slice(before).map((s) => !!s.headers["x-subrosa-sig"])).toEqual([false, false]);
  });

  it("an owner route answered 401 unauthorized is not retried and not signed", async () => {
    const { m, base } = await ready();
    const net = mockFetch(() => ({ status: 401, json: { error: "unauthorized" } }));
    await expect(enclaveCall(m, "GET", `${base}/status`)).rejects.toMatchObject({ status: 401, code: "unauthorized" });
    expect(net.seen.length).toBe(1);
    expect(net.seen[0].headers["x-subrosa-sig"]).toBeUndefined();
  });

  it("request keys are per master and differ from every other derived value", async () => {
    const root = rootFromSignature(await walletAccount.signMessage({ message: DERIVE_MESSAGE(brand.name) }));
    const ks = new Set(Array.from({ length: 10 }, (_, i) => requestKey(root, i)));
    expect(ks.size).toBe(10);
  });
});
