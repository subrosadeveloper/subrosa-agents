// P-G-01 (port review r1): the trading (venue agent) key object signs allow-listed Hyperliquid L1 actions only. It has
// no general signTypedData, signMessage or signTransaction, so a future call site cannot have it sign agentSendAsset,
// staking, a transfer or any other typed data; the 4-action allow-list and the builder scan run inside the key object.
import { describe, expect, test } from "bun:test";
import { recoverTypedDataAddress } from "viem";
import { HL_AGENT_ACTIONS, HL_REFUSED_ACTIONS } from "../../../sdk/src/venues/hyperliquid";
import { MemorySealer } from "../../src/enclave/sealer";
import { ForbiddenActionError, actionHash, l1TypedData } from "../../src/venues/hyperliquid/signing";
import { addMaster, makeEnv } from "./helpers";

const T0 = Date.UTC(2026, 10, 17, 15, 0);
const trading = async () => {
  const env = await makeEnv({ sealer: new MemorySealer(new Uint8Array(32).fill(5)) });
  const m = await addMaster(env, T0, "quiet-dip", { watchlist: ["NVDA"], dipPct: 2, weeklyLimitUsd: 500, venue: "hl-tradexyz" });
  return env.vault.signer(m, "hl-tradexyz", T0);
};

describe("venue signer: Hyperliquid L1 actions from the allow-list only", () => {
  test("no general signing method is on the key object", async () => {
    const s = await trading();
    for (const f of ["signTypedData", "signMessage", "signTransaction", "sign"]) expect((s as unknown as Record<string, unknown>)[f]).toBeUndefined();
    expect(Object.isFrozen(s)).toBe(true);
    expect(typeof s.signL1Action).toBe("function");
  });

  test("every refused action type, case variants and builder fields throw before signing", async () => {
    const s = await trading();
    for (const t of HL_REFUSED_ACTIONS) {
      for (const v of [t, t.toUpperCase(), t[0].toUpperCase() + t.slice(1)])
        await expect(s.signL1Action({ type: v, destination: "0x1111111111111111111111111111111111111111", amount: "1" }, 1, "mainnet")).rejects.toBeInstanceOf(ForbiddenActionError);
    }
    for (const bad of [null, {}, { type: 1 }, { type: "cDeposit", wei: 1 }, { type: "tokenDelegate" }])
      await expect(s.signL1Action(bad, 1, "mainnet")).rejects.toBeInstanceOf(ForbiddenActionError);
    await expect(s.signL1Action({ type: "order", orders: [], grouping: "na", builder: { b: "0x1", f: 1 } }, 1, "mainnet")).rejects.toBeInstanceOf(ForbiddenActionError);
  });

  test("an allow-listed action is signed by the agent key over the phantom-agent hash", async () => {
    const s = await trading();
    expect(HL_AGENT_ACTIONS.length).toBe(4);
    const action = { type: "order", orders: [], grouping: "na" };
    const sig = await s.signL1Action(action, 7, "testnet");
    const hex = `0x${sig.r.slice(2)}${sig.s.slice(2)}${sig.v.toString(16)}` as `0x${string}`;
    const td = l1TypedData(actionHash(action, 7, null), "testnet");
    expect((await recoverTypedDataAddress({ ...td, signature: hex })).toLowerCase()).toBe(s.address.toLowerCase());
  });
});
