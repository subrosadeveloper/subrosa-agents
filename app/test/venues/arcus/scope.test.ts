// R1: accountIndex must be an integer 0-9; 255 and 10-254 throw before any signing or request; the typed data always
// carries accountIndex (the index-less CreateApiKey type is never produced).
import { describe, expect, test } from "bun:test";
import { ArcusAdapter, keyRequest, placePayload, signRequest } from "../../../src/venues/arcus";
import { createApiKeyTypedData } from "../../../../sdk/src/venues/arcus";
import { OWNER, mockFetch, testKey } from "./helpers";

const BAD = [255, 10, 11, 100, 254, -1, 1.5, NaN, Infinity];
const PUB = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";

describe("R1 scope: one sub-account 0-9, never 255", () => {
  test("adapter constructor refuses bad indexes with no request made", () => {
    for (const i of BAD) {
      const { f, calls } = mockFetch();
      let signed = 0;
      const key = { publicKeyHex: PUB, sign: (m: Uint8Array) => { signed++; return testKey().sign(m); } };
      expect(() => new ArcusAdapter({ net: "testnet", owner: OWNER, accountIndex: i, key, fetch: f })).toThrow(/0-9/);
      expect(calls.length).toBe(0); expect(signed).toBe(0);
    }
  });
  test("keyRequest and createApiKeyTypedData refuse bad indexes", () => {
    for (const i of BAD) {
      expect(() => keyRequest(OWNER, PUB, i, 1_794_000_000_000)).toThrow();
      expect(() => createApiKeyTypedData({ chainId: 4663, apiWalletName: "x", apiWalletPublicKey: PUB, validUntilMs: 1_800_000_000_000, accountIndex: i, nonce: "1" })).toThrow();
    }
  });
  test("signRequest and payload builders refuse bad indexes before signing", () => {
    let signed = 0;
    const key = { publicKeyHex: PUB, sign: (m: Uint8Array) => { signed++; return new Uint8Array(64); } };
    for (const i of BAD) {
      expect(() => signRequest(key, "POST", "/v1/cancelAllOrders", JSON.stringify({ address: OWNER, accountIndex: i }), 1n)).toThrow();
      expect(() => placePayload({ ad: OWNER, ai: i, ct: 1n, g: 1n, m: 23, p: 1n, q: 1n, r: 0, s: 0, t: 0 })).toThrow();
    }
    expect(signed).toBe(0);
  });
  test("every index 0-9 is accepted and the typed data always includes accountIndex", () => {
    for (let i = 0; i <= 9; i++) {
      const { body, typedData } = keyRequest(OWNER, PUB, i, 1_794_000_000_000);
      expect(body.accountIndex).toBe(i);
      expect(typedData.message.accountIndex).toBe(i);
      expect(typedData.types.CreateApiKey.map((t) => t.name)).toContain("accountIndex");
      expect(typedData.domain).toEqual({ name: "Arcus API Key", version: "1", chainId: 4663 });
      expect("verifyingContract" in typedData.domain).toBe(false);
    }
  });
});
