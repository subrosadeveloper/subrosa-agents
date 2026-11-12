// R10 (testnet live, ARCUS_TESTNET_LIVE=1): createApiKey for index 1 with a 2-day expiry, then place and cancel one
// resting order, read positions and fills. Placing needs a funded testnet account (Testnet Deposit in the Arcus app,
// or the on-chain USDG mint + PaxosDepositProxy deposit, which needs RH-testnet gas): without funds the order step
// prints BLOCKED with the address and records the venue's answer. Also records the reduce-only answer outside RTH.
import { describe, expect, test } from "bun:test";
import { ArcusAdapter } from "../../../../src/venues/arcus";
import { LIVE, RUNBOOK, master, redact, register, save, tradeKey } from "./live-helpers";
import { arcusFetch } from "../../../../src/venues/arcus";
import { API } from "./live-helpers";

describe.skipIf(!LIVE)("arcus testnet: key, order, cancel, reads", () => {
  test("createApiKey(index 1, 2 days) then place/cancel and read", async () => {
    const m = master(); const key = tradeKey(1);
    const reg = await register(m, key, 1, 2);
    expect(reg.status).toBe(200);
    const vu = Number(reg.json?.validUntil);
    expect(vu).toBeGreaterThan(Date.now() + 86_400_000);
    expect(vu).toBeLessThanOrEqual(Date.now() + 2 * 86_400_000 + 60_000);

    const a = new ArcusAdapter({ net: "testnet", owner: m.address, accountIndex: 1, key });
    const equity = await a.equityUsd();
    const positions = await a.positions();
    const fills = await a.fills(Date.now() - 86_400_000);
    const spy = await a.market("SPX");
    const cid = `0x${Date.now().toString(16).padStart(32, "0")}` as `0x${string}`;
    const open = await a.place({ market: "SPX", side: "buy", usd: 10, leverage: 1, reduceOnly: false, limitPx: Number(spy.markPrice) * 0.8, tif: "Gtc", clientId: cid });
    const cancel = open.ok ? await a.cancel("SPX", cid) : null;
    const ro = await a.place({ market: "SPX", side: "sell", usd: 10, leverage: 1, reduceOnly: true, tif: "Ioc", clientId: `0x${(Date.now() + 1).toString(16).padStart(32, "0")}` });
    const acct = await arcusFetch(`${API}/v1/account?address=${m.address}&accountIndex=1`, { method: "GET" });
    save("live-order.json", { master: m.address, keyAccountIndex: 1, createApiKey: redact(reg), account: redact(acct), equity, positions, fills,
      spy: { isOutsideRth: spy.isOutsideRth, status: spy.status }, placeOpen: open, cancel, reduceOnlyOutsideRth: { isOutsideRth: spy.isOutsideRth, result: ro } });
    // Gateway acceptance (202 + orderId) proves the signature, scope and body; the engine outcome streams on the WS only.
    if (equity <= 0) console.log(`NOTE (Arcus testnet funds): account index 1 of ${m.address} is unfunded, so the engine rejects the order after the 202. Runbook: ${RUNBOOK}`);
    expect(open.ok).toBe(true);
    expect(cancel?.ok).toBe(true);
    if (spy.isOutsideRth) expect(ro.ok || (ro as any).code !== "venue_closed").toBe(true);
  });
});
