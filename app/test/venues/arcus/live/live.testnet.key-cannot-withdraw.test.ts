// R11 (testnet live, ARCUS_TESTNET_LIVE=1): a key from the public createApiKey, scoped to index 1,
// (a) cannot withdraw: POST /v1/withdraw signed with the Ed25519 key (WithdrawV1, op 5) is refused (403 per docs), and
// (b) cannot trade index 2: a placeOrder for accountIndex 2 is refused with 403.
// Neither needs funds. Responses go to test/fixtures/arcus/key-cannot-withdraw.json. Until this has passed, 09 refuses
// mainnet Arcus (09 R11).
import { describe, expect, test } from "bun:test";
import { canonicalJson, placePayload, mapArcusError, arcusFetch } from "../../../../src/venues/arcus";
import { API, LIVE, master, redact, register, save, tradeKey } from "./live-helpers";

const enc = new TextEncoder();
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

describe.skipIf(!LIVE)("arcus testnet: scoped trade key cannot withdraw or use another index", () => {
  test("withdraw with the Ed25519 key → refused; order on index 2 with an index-1 key → 403", async () => {
    const m = master(); const key = tradeKey(1);
    const reg = await register(m, key, 1, 2);
    expect(reg.status).toBe(200);
    expect(reg.json?.accountIndex).toBe(1);

    // (a) Built by hand for this test only: the adapter cannot sign /v1/withdraw (R6).
    const ct = BigInt(Date.now()) * 1_000_000n; const nonce = ct.toString();
    const payload = `{"ad":"${m.address.toLowerCase()}","ai":1,"ct":${ct},"n":"${nonce}","op":5,"q":1000000000,"v":1}`;
    const wBody = canonicalJson({ ethereumAddress: m.address, accountIndex: 1, amount: "1000000000", nonce });
    const w = await arcusFetch(`${API}/v1/withdraw`, { method: "POST", body: wBody,
      headers: { "X-API-Key": key.publicKeyHex, "X-Timestamp": ct.toString(), "X-Signature": hex(key.sign(enc.encode(payload))) } });

    // (b) A correctly signed order whose accountIndex (2) is outside the key's scope (1).
    const ct2 = BigInt(Date.now()) * 1_000_000n + 7n; const gUs = ct2 / 1000n + 40n * 86_400_000_000n;
    const typed = placePayload({ ad: m.address, ai: 2, ct: ct2, g: gUs * 1000n, m: 23, p: 50000n, q: 100000n, r: 0, s: 0, t: 0 });
    const oBody = canonicalJson({ address: m.address, accountIndex: 2, marketId: 23, orderSide: "BUY", orderType: "LIMIT", quantity: "0.01",
      price: "500", timeInForce: "GTT", goodTilTime: gUs.toString(), reduceOnly: false, timestamp: ct2 });
    const o = await arcusFetch(`${API}/v1/placeOrder?address=${m.address}`, { method: "POST", body: oBody,
      headers: { "X-API-Key": key.publicKeyHex, "X-Timestamp": ct2.toString(), "X-Signature": hex(key.sign(enc.encode(typed))) } });

    save("key-cannot-withdraw.json", { master: m.address, apiKey: key.publicKeyHex, keyAccountIndex: 1,
      createApiKey: redact(reg), withdrawWithKey: redact(w), orderOnIndex2: redact(o) });
    expect([401, 403]).toContain(w.status);
    expect(w.status).toBe(403);
    expect(o.status).toBe(403);
    expect(mapArcusError(o)).toBe("scope_mismatch");
  });
});
