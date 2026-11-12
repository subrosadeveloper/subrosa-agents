// R6: the Ed25519 key cannot sign withdraw, transfer or key-management requests: the adapter has no such method and
// signRequest refuses every path outside placeOrder / cancelOrder / cancelAllOrders / setLeverage.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { ArcusAdapter, ForbiddenArcusPathError, signRequest } from "../../../src/venues/arcus";
import { FIX, OWNER, testKey } from "./helpers";

const FORBIDDEN = ["/v1/withdraw", "/v1/transfer", "/v1/internalTransfer", "/v1/subaccountTransfer", "/v1/createApiKey", "/v1/revokeApiKey",
  "/v1/settleLoan", "/v1/scheduleCancel", "/v1/batchPlaceOrders", "/v1/affiliate/code", "/v1/withdraw?x=1", "/v1/placeOrder/../withdraw"];

describe("R6 no withdraw path", () => {
  test("signRequest refuses every non-trade path without signing", () => {
    let signed = 0;
    const key = { publicKeyHex: testKey().publicKeyHex, sign: (m: Uint8Array) => { signed++; return testKey().sign(m); } };
    const body = JSON.stringify({ address: OWNER, accountIndex: 1, ethereumAddress: OWNER, amount: "1", nonce: "1" });
    for (const p of FORBIDDEN) expect(() => signRequest(key, "POST", p, body, 1n, "{}")).toThrow(ForbiddenArcusPathError);
    expect(() => signRequest(key, "GET", "/v1/placeOrder", body, 1n, "{}")).toThrow(ForbiddenArcusPathError);
    expect(signed).toBe(0);
  });
  test("the adapter exposes no withdraw / transfer / key method", () => {
    const names = Object.getOwnPropertyNames(ArcusAdapter.prototype).join(" ").toLowerCase();
    for (const w of ["withdraw", "transfer", "createapikey", "revoke", "send", "deposit"]) expect(names.includes(w)).toBe(false);
  });
  test("recorded testnet answer: a public createApiKey key signing WithdrawV1 is refused 403", () => {
    const j = JSON.parse(readFileSync(`${FIX}key-cannot-withdraw.json`, "utf8"));
    expect(j.withdrawWithKey.status).toBe(403);
    expect(String(j.withdrawWithKey.body.error)).toMatch(/withdraw permission/);
  });
});
