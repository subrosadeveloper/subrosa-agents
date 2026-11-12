// R2: validUntil (ms) is always explicit and within [now + 1 day, now + 30 days].
import { describe, expect, test } from "bun:test";
import { keyRequest } from "../../../src/venues/arcus";
import { createApiKeyTypedData } from "../../../../sdk/src/venues/arcus";
import { OWNER } from "./helpers";

const PUB = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
const NOW = 1_794_000_000_000; const DAY = 86_400_000;

describe("R2 expiry", () => {
  test("default is 30 days, in ms, signed and sent as the same value", () => {
    const { body, typedData } = keyRequest(OWNER, PUB, 1, NOW);
    expect(body.validUntil).toBe(NOW + 30 * DAY);
    expect(typedData.message.validUntil).toBe(BigInt(NOW + 30 * DAY));
    expect(typedData.types.CreateApiKey.map((t) => t.name)).toContain("validUntil");
  });
  test("1 and 30 days pass; under 1 or over 30 throw", () => {
    expect(keyRequest(OWNER, PUB, 1, NOW, 1).body.validUntil).toBe(NOW + DAY);
    expect(keyRequest(OWNER, PUB, 1, NOW, 2).body.validUntil).toBe(NOW + 2 * DAY);
    for (const d of [0, 0.5, 30.01, 31, 180, -1, NaN]) expect(() => keyRequest(OWNER, PUB, 1, NOW, d)).toThrow();
  });
  test("the sdk builder refuses a missing or out-of-window validUntil", () => {
    const base = { chainId: 46630 as const, apiWalletName: "k", apiWalletPublicKey: PUB, accountIndex: 1, nonce: "1", nowMs: NOW };
    expect(() => createApiKeyTypedData({ ...base, validUntilMs: undefined as any })).toThrow();
    expect(() => createApiKeyTypedData({ ...base, validUntilMs: 0 })).toThrow();
    expect(() => createApiKeyTypedData({ ...base, validUntilMs: NOW + DAY - 1 })).toThrow();
    expect(() => createApiKeyTypedData({ ...base, validUntilMs: NOW + 30 * DAY + 1 })).toThrow();
    expect(createApiKeyTypedData({ ...base, validUntilMs: NOW + 30 * DAY }).message.validUntil).toBe(BigInt(NOW + 30 * DAY));
  });
  test("the recorded testnet answer honoured a 2-day expiry", async () => {
    const f = Bun.file(new URL("../../fixtures/arcus/key-cannot-withdraw.json", import.meta.url).pathname);
    if (!(await f.exists())) return;
    const j = await f.json();
    const created = j.createApiKey.body.createdAt / 1000;
    expect(j.createApiKey.body.validUntil - created).toBeGreaterThan(2 * DAY - 120_000);
    expect(j.createApiKey.body.validUntil - created).toBeLessThan(2 * DAY + 120_000);
    expect(j.createApiKey.body.allSubaccounts).toBe(false);
  });
});
