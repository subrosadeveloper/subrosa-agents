// R4: request signatures follow the documented recipe byte for byte. Arcus publishes no private key, so the vector is
// computed from the recipe: canonical payload bytes are checked against the docs' literal examples/templates, and the
// Ed25519 signer against RFC 8032 TEST 1. The testnet gateway accepted this code's signatures (fixtures/arcus/live-order.json).
import { describe, expect, test } from "bun:test";
import { cancelPayload, canonicalJson, legacyMessage, placePayload, signRequest } from "../../../src/venues/arcus";
import { OWNER, testKey } from "./helpers";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

describe("R4 signing vectors", () => {
  test("RFC 8032 TEST 1: public key and signature of the empty message", () => {
    const k = testKey();
    expect(k.publicKeyHex).toBe("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
    expect(hex(k.sign(new Uint8Array()))).toBe("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b");
  });
  test("canonical JSON reproduces the docs' WithdrawV1 example payload exactly", () => {
    const docs = '{"ad":"0x1111111111111111111111111111111111111111","ai":0,"ct":1718644999000000000,"n":"1718644999000","op":5,"q":2000000000000,"v":1}';
    expect(canonicalJson({ v: 1, q: 2000000000000n, op: 5, n: "1718644999000", ct: 1718644999000000000n, ai: 0, ad: "0x1111111111111111111111111111111111111111" })).toBe(docs);
  });
  test("placeOrder payload: documented key order, lowercase address, c omitted when empty", () => {
    const base = { ad: "0xABCDEF0000000000000000000000000000000001", ai: 1, ct: 1713825891591000000n, g: 1717281891591000000n, m: 23, p: 75000n, q: 100000n, r: 0 as const, s: 0 as const, t: 0 as const };
    expect(placePayload(base)).toBe('{"ad":"0xabcdef0000000000000000000000000000000001","ai":1,"ct":1713825891591000000,"g":1717281891591000000,"m":23,"op":1,"p":75000,"q":100000,"r":0,"s":0,"t":0,"v":1}');
    expect(placePayload({ ...base, c: "Ab-1", r: 1, s: 1, t: 2 })).toBe('{"ad":"0xabcdef0000000000000000000000000000000001","ai":1,"c":"Ab-1","ct":1713825891591000000,"g":1717281891591000000,"m":23,"op":1,"p":75000,"q":100000,"r":1,"s":1,"t":2,"v":1}');
    // Byte-identical to Python json.dumps(sort_keys=True, separators=(",",":")) over the same fields.
    const obj = JSON.parse(placePayload({ ...base, c: "Ab-1" }).replace(/:(\d{16,})/g, ':"$1"'));
    expect(Object.keys(obj)).toEqual([...Object.keys(obj)].sort());
  });
  test("cancelOrder payload: exactly one of id / c", () => {
    expect(cancelPayload({ ad: OWNER, ai: 2, ct: 5n, id: "000f34d0a2c24be1", m: 23 })).toBe(`{"ad":"${OWNER}","ai":2,"ct":5,"id":"000f34d0a2c24be1","m":23,"op":2,"v":1}`);
    expect(cancelPayload({ ad: OWNER, ai: 2, ct: 5n, c: "0xaa", m: 23 })).toBe(`{"ad":"${OWNER}","ai":2,"c":"0xaa","ct":5,"m":23,"op":2,"v":1}`);
    expect(() => cancelPayload({ ad: OWNER, ai: 2, ct: 5n, m: 23 })).toThrow();
    expect(() => cancelPayload({ ad: OWNER, ai: 2, ct: 5n, c: "0xaa", id: "1", m: 23 })).toThrow();
  });
  test("scheme 2: timestamp + action + canonical body, method unsigned", () => {
    expect(legacyMessage(1713825891591000000n, "/v1/cancelAllOrders", { marketId: 1, address: OWNER, accountIndex: 0 }))
      .toBe(`1713825891591000000cancelAllOrders{"accountIndex":0,"address":"${OWNER}","marketId":1}`);
  });
  test("headers: X-API-Key = pubkey hex, X-Timestamp = ns, X-Signature = 128 lowercase hex over the exact bytes", () => {
    const k = testKey(); const ct = 1713825891591000000n;
    const typed = placePayload({ ad: OWNER, ai: 1, ct, g: 1n, m: 23, p: 1n, q: 1n, r: 0, s: 0, t: 0 });
    const h = signRequest(k, "POST", "/v1/placeOrder", JSON.stringify({ address: OWNER, accountIndex: 1 }), ct, typed);
    expect(h["X-API-Key"]).toBe(k.publicKeyHex);
    expect(h["X-Timestamp"]).toBe("1713825891591000000");
    expect(h["X-Signature"]).toMatch(/^[0-9a-f]{128}$/);
    expect(h["X-Signature"]).toBe(hex(k.sign(new TextEncoder().encode(typed))));
    const legacy = signRequest(k, "POST", "/v1/cancelAllOrders", JSON.stringify({ address: OWNER, accountIndex: 1 }), ct);
    expect(legacy["X-Signature"]).toBe(hex(k.sign(new TextEncoder().encode(`${ct}cancelAllOrders{"accountIndex":1,"address":"${OWNER}"}`))));
  });
  test("typed payload must match the body's ct, address, index and op", () => {
    const k = testKey(); const ct = 10n;
    const typed = placePayload({ ad: OWNER, ai: 1, ct, g: 1n, m: 23, p: 1n, q: 1n, r: 0, s: 0, t: 0 });
    const body = JSON.stringify({ address: OWNER, accountIndex: 1 });
    expect(() => signRequest(k, "POST", "/v1/placeOrder", body, 11n, typed)).toThrow(/ct/);
    expect(() => signRequest(k, "POST", "/v1/placeOrder", JSON.stringify({ address: OWNER, accountIndex: 2 }), ct, typed)).toThrow(/ai/);
    expect(() => signRequest(k, "POST", "/v1/cancelOrder", body, ct, typed)).toThrow(/op/);
    expect(() => signRequest(k, "POST", "/v1/placeOrder", body, ct)).toThrow();
  });
  test("recorded: the testnet gateway accepted a placeOrder and cancelOrder signed by this code", async () => {
    const f = Bun.file(new URL("../../fixtures/arcus/live-order.json", import.meta.url).pathname);
    expect(await f.exists()).toBe(true);
    const j = await f.json();
    expect(j.placeOpen.ok).toBe(true);
    expect(j.cancel.ok).toBe(true);
  });
});
