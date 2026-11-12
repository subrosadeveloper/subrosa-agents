import { describe, expect, test } from "bun:test";
import { privateKeyToAccount } from "viem/accounts";
import { recoverTypedDataAddress } from "viem";
import { arcusWithdrawTypedData, createApiKeyTypedData, splitSig } from "../src/venues/arcus";

// Public test key (hyperliquid-python-sdk tests); it holds nothing.
const acct = privateKeyToAccount("0x0123456789012345678901234567890123456789012345678901234567890123"); // test-key
const PUB = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
const NOW = 1_794_000_000_000; const DAY = 86_400_000;

describe("arcus typed data", () => {
  test("createApiKey: documented domain (no verifyingContract) and the nonce + accountIndex type", async () => {
    const td = createApiKeyTypedData({ chainId: 46630, apiWalletName: "sbr-1", apiWalletPublicKey: PUB, validUntilMs: NOW + 2 * DAY, accountIndex: 1, nonce: "1794000000000000000", nowMs: NOW });
    expect(td.domain).toEqual({ name: "Arcus API Key", version: "1", chainId: 46630 });
    expect(td.types.CreateApiKey.map((t) => `${t.type} ${t.name}`).join(",")).toBe("string apiWalletName,string apiWalletPublicKey,uint256 validUntil,string nonce,uint8 accountIndex");
    const sig = await acct.signTypedData(td);
    expect(await recoverTypedDataAddress({ ...td, signature: sig })).toBe(acct.address);
  });
  test("createApiKey refuses 255, 10, a missing or >30-day validUntil, and a 0x-prefixed key", () => {
    const base = { chainId: 4663 as const, apiWalletName: "k", apiWalletPublicKey: PUB, validUntilMs: NOW + DAY, accountIndex: 1, nonce: "1", nowMs: NOW };
    expect(() => createApiKeyTypedData({ ...base, accountIndex: 255 })).toThrow(/never 255/);
    expect(() => createApiKeyTypedData({ ...base, accountIndex: 10 })).toThrow();
    expect(() => createApiKeyTypedData({ ...base, validUntilMs: NOW + 31 * DAY })).toThrow();
    expect(() => createApiKeyTypedData({ ...base, validUntilMs: undefined as any })).toThrow();
    expect(() => createApiKeyTypedData({ ...base, apiWalletPublicKey: `0x${PUB.slice(2)}` })).toThrow();
    expect(() => createApiKeyTypedData({ ...base, chainId: 1 as any })).toThrow();
  });
  test("withdraw: Arcus Withdraw domain with the BridgeVault, master-signed and recoverable", async () => {
    const td = arcusWithdrawTypedData({ chainId: 4663, bridgeVault: "0x14b107cf534239c59571b066cb6497a321da897c", ethereumAddress: acct.address,
      accountIndex: 0, amount: 5_000_000_000_000n, nonce: "b1c2d3e4-5f60-7182-93a4-b5c6d7e8f901" });
    expect(td.domain).toEqual({ name: "Arcus Withdraw", version: "1", chainId: 4663, verifyingContract: "0x14b107cf534239c59571b066cb6497a321da897c" });
    expect(td.types.Withdraw.map((t) => `${t.type} ${t.name}`).join(",")).toBe("address ethereumAddress,uint8 accountIndex,uint256 amount,string nonce");
    const sig = await acct.signTypedData(td);
    expect(await recoverTypedDataAddress({ ...td, signature: sig })).toBe(acct.address);
    const { r, s, v } = splitSig(sig);
    expect(r).toMatch(/^0x[0-9a-f]{64}$/); expect(s).toMatch(/^0x[0-9a-f]{64}$/); expect(["0x1b", "0x1c"]).toContain(v);
    expect(() => arcusWithdrawTypedData({ ...td.message, chainId: 4663, bridgeVault: "0x12", amount: 1n } as any)).toThrow();
    expect(() => arcusWithdrawTypedData({ chainId: 4663, bridgeVault: "0x14b107cf534239c59571b066cb6497a321da897c", ethereumAddress: acct.address, accountIndex: 0, amount: 0n, nonce: "1" })).toThrow();
  });
  test("splitSig adds 27 to a 0/1 v", () => {
    expect(splitSig(`0x${"11".repeat(64)}00`).v).toBe("0x1b");
    expect(splitSig(`0x${"11".repeat(64)}01`).v).toBe("0x1c");
  });
});
