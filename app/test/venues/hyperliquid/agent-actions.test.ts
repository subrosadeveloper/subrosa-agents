// R5: the agent signer can only sign HL_AGENT_ACTIONS; user-signed types throw BEFORE the signer is called.
import { describe, expect, test } from "bun:test";
import { signL1Action, ForbiddenActionError } from "../../../src/venues/hyperliquid";
import { HL_AGENT_ACTIONS, HL_REFUSED_ACTIONS } from "../../../../sdk/src/venues/hyperliquid";
import { freshSigner, mockVenue, MASTER, CLOID } from "./helpers";
import { HyperliquidAdapter } from "../../../src/venues/hyperliquid";

const USER_SIGNED = [...HL_REFUSED_ACTIONS, "AgentSendAsset", "agentsendasset", "dummy", ""];

describe("R5 agent actions only", () => {
  for (const t of USER_SIGNED) {
    test(`${t || "(empty)"} throws before signing`, async () => {
      const s = freshSigner();
      await expect(signL1Action(s, { type: t, destination: MASTER, amount: "1", time: 1 }, 1, "testnet")).rejects.toBeInstanceOf(ForbiddenActionError);
      expect(s.signed).toHaveLength(0);
    });
  }
  test("D51: agentSendAsset and every staking or delegation action are refused by exact name", async () => {
    for (const t of ["agentSendAsset", "cDeposit", "cWithdraw", "tokenDelegate", "claimRewards", "linkStakingUser", "stakingLinkDisableTradingUser", "CValidatorAction", "CSignerAction"]) {
      expect(HL_REFUSED_ACTIONS as readonly string[]).toContain(t);
      const s = freshSigner();
      await expect(signL1Action(s, { type: t, token: "HYPE", wei: 1, validator: MASTER, isUndelegate: false, nonce: 1 }, 1, "mainnet")).rejects.toBeInstanceOf(ForbiddenActionError);
      expect(s.signed).toHaveLength(0);
    }
  });
  test("the allow-list is exactly what the adapter sends, and never overlaps the refused list", () => {
    expect([...HL_AGENT_ACTIONS].sort()).toEqual(["cancel", "cancelByCloid", "order", "updateLeverage"]);
    for (const t of HL_AGENT_ACTIONS) expect(HL_REFUSED_ACTIONS as readonly string[]).not.toContain(t);
  });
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
    // every allowed type is one the adapter really sends
    expect(new Set(ad.posted.map((a) => (a as any).type))).toEqual(new Set(HL_AGENT_ACTIONS));
  });
});
