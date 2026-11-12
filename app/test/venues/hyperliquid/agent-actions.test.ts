// R5: the agent signer can only sign HL_AGENT_ACTIONS; user-signed types throw BEFORE the signer is called.
import { describe, expect, test } from "bun:test";
import { signL1Action, ForbiddenActionError } from "../../../src/venues/hyperliquid";
import { HL_AGENT_ACTIONS } from "../../../../sdk/src/venues/hyperliquid";
import { freshSigner, mockVenue, MASTER, CLOID } from "./helpers";
import { HyperliquidAdapter } from "../../../src/venues/hyperliquid";

const USER_SIGNED = ["withdraw3", "usdSend", "spotSend", "sendAsset", "usdClassTransfer", "approveAgent", "approveBuilderFee", "agentSendAsset", "vaultTransfer", "subAccountTransfer", "createSubAccount", "tokenDelegate", "convertToMultiSigUser", "dummy", ""];

describe("R5 agent actions only", () => {
  for (const t of USER_SIGNED) {
    test(`${t || "(empty)"} throws before signing`, async () => {
      const s = freshSigner();
      await expect(signL1Action(s, { type: t, destination: MASTER, amount: "1", time: 1 }, 1, "testnet")).rejects.toBeInstanceOf(ForbiddenActionError);
      expect(s.signed).toHaveLength(0);
    });
  }
  test("missing or non-string type throws", async () => {
    const s = freshSigner();
    await expect(signL1Action(s, {}, 1, "testnet")).rejects.toThrow();
    await expect(signL1Action(s, null, 1, "testnet")).rejects.toThrow();
    expect(s.signed).toHaveLength(0);
  });
  test("every agent action type is signable", async () => {
    for (const t of HL_AGENT_ACTIONS) await expect(signL1Action(freshSigner(), { type: t }, 1, "testnet")).resolves.toBeDefined();
  });
  test("everything the adapter posts is an agent action", async () => {
    const v = await mockVenue({ info: (b) => (b.type === "openOrders" ? [{ coin: "xyz:TSLA", oid: 7 }] : undefined) });
    const ad = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: MASTER, agent: freshSigner(), fetch: v.fetch });
    await ad.place({ market: "TSLA", side: "buy", usd: 50, leverage: 2, reduceOnly: false, tif: "Ioc", clientId: CLOID });
    await ad.cancel("TSLA", CLOID); await ad.cancelAll();
    for (const a of ad.posted) expect(HL_AGENT_ACTIONS as readonly string[]).toContain((a as any).type);
    expect(ad.posted.length).toBe(4);
  });
});
