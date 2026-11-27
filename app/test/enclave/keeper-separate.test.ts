// The three enclave key roles stay apart: a seat's trading (venue agent) key, the ReceiptBoard reporter key and the
// W1.5 keeper intent key are three different keys on three derivation paths. The keeper key can sign neither a trade
// nor a board post: it has no signTypedData/signMessage/signTransaction, assertVenueSigner refuses it, the venue
// signer and the board refuse it, and signKeeperIntent refuses order and approveAgent typed data.
import { describe, expect, test } from "bun:test";
import { privateKeyToAccount } from "viem/accounts";
import { approveAgent } from "../../../sdk/src/venues/hyperliquid";
import { KEEPER_DOMAIN_NAME, KEEPER_PATH, KEEPER_PRIMARY_TYPE, KeyVault, REPORTER_PATH, VaultError, assertVenueSigner } from "../../src/enclave/vault";
import { MemorySealer } from "../../src/enclave/sealer";
import { signL1Action } from "../../src/venues/hyperliquid";
import { postEpoch } from "../../src/statements/chain";
import { addMaster, makeEnv } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0);
const intent = (name = KEEPER_DOMAIN_NAME, primaryType = KEEPER_PRIMARY_TYPE) => ({
  domain: { name, version: "1", chainId: 99901 },
  types: { [primaryType]: [{ name: "vault", type: "address" }, { name: "nonce", type: "uint256" }] },
  primaryType, message: { vault: "0x1111111111111111111111111111111111111111", nonce: 1n },
});

describe("keeper key: a third key that signs keeper intents only", () => {
  test("trading, reporter and keeper keys are three different keys on three paths", async () => {
    const env = await makeEnv({ sealer: new MemorySealer(new Uint8Array(32).fill(3)) });
    const m = await addMaster(env, T0, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 500, venue: "hl-tradexyz" });
    const trading = await env.vault.signer(m, "hl-tradexyz", T0);
    const rep = await env.vault.reporter(), keep = await env.vault.keeper();
    const addrs = [(trading as { address: string }).address, rep.address, keep.address].map((a) => a.toLowerCase());
    expect(new Set(addrs).size).toBe(3);
    expect(new Set([KEEPER_PATH, REPORTER_PATH]).size).toBe(2);
    expect(KEEPER_PATH).toBe("keeper/v1");
    // the keeper address is the key its own path derives, and stable across a reopen
    const sealer = new MemorySealer(new Uint8Array(32).fill(4));
    const k1 = await (await KeyVault.open(sealer)).keeper(), k2 = await (await KeyVault.open(sealer)).keeper();
    expect(k1.address).toBe(k2.address);
    expect(privateKeyToAccount(`0x${Buffer.from(await sealer.deriveKey(KEEPER_PATH)).toString("hex")}`).address).toBe(k1.address);
    expect(JSON.stringify(k1)).toBe(JSON.stringify({ role: "keeper", address: k1.address }));
  });

  test("the keeper key cannot sign a trade", async () => {
    const keep = await (await KeyVault.open(new MemorySealer())).keeper();
    expect(keep.role).toBe("keeper");
    for (const f of ["signTypedData", "signMessage", "signTransaction"]) expect((keep as unknown as Record<string, unknown>)[f]).toBeUndefined();
    expect(() => assertVenueSigner(keep)).toThrow(/not a venue signer/);
    await expect(signL1Action(keep as never, { type: "order", orders: [], grouping: "na" }, 1, "mainnet")).rejects.toThrow();
    // order-shaped and approveAgent typed data are refused by name, not signed
    const hlOrder = { domain: { name: "Exchange", version: "1", chainId: 1337 }, types: { Agent: [{ name: "source", type: "string" }, { name: "connectionId", type: "bytes32" }] }, primaryType: "Agent", message: { source: "a", connectionId: `0x${"00".repeat(32)}` } };
    await expect(keep.signKeeperIntent(hlOrder)).rejects.toBeInstanceOf(VaultError);
    const { typedData } = approveAgent({ agentAddress: "0x2222222222222222222222222222222222222222", agentName: "a", validUntilMs: T0 + 86_400_000, nonce: T0 }, T0);
    await expect(keep.signKeeperIntent(typedData)).rejects.toBeInstanceOf(VaultError);
    await expect(keep.signKeeperIntent(intent("Subrosa Keeper", "Order"))).rejects.toBeInstanceOf(VaultError);
    await expect(keep.signKeeperIntent(intent("Exchange"))).rejects.toBeInstanceOf(VaultError);
    await expect(keep.signKeeperIntent(null)).rejects.toBeInstanceOf(VaultError);
    // the one thing it signs: a KeeperIntent under the keeper domain
    expect(await keep.signKeeperIntent(intent())).toMatch(/^0x[0-9a-f]{130}$/);
  });

  test("the keeper key cannot post to the board", async () => {
    const keep = await (await KeyVault.open(new MemorySealer())).keeper();
    const bundle = { bookId: `0x${"11".repeat(32)}`, epoch: 1, root: `0x${"22".repeat(32)}`, dataHash: `0x${"33".repeat(32)}`, count: 1 };
    await expect(postEpoch(bundle as never, keep as never, { client: {}, address: "0x4444444444444444444444444444444444444444" } as never)).rejects.toThrow(/only the reporter signer posts/);
  });
});
