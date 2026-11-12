// R10 (testnet live; skips unless HL_TESTNET_LIVE=1): approve a fresh agent with a 2-day expiry, read valid_until back,
// place and cancel a tiny xyz order, open and close a $12 position, read position and fills. Needs a funded testnet
// master (see the runbook); unfunded, the funded steps are skipped and marked BLOCKED, the signature checks still run.
import { describe, expect, test } from "bun:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { buildApproval, HyperliquidAdapter, signL1Action } from "../../../../src/venues/hyperliquid";
import { LIVE, RUNBOOK, balances, exchange, info, master, newAgent, sigOf } from "./live-helpers";

const MIN_XYZ_USD = 15;
const m = LIVE ? master() : null;
const bal = m ? await balances(m.address) : null;
const funded = !!bal && bal.xyz >= MIN_XYZ_USD;
if (LIVE && !funded) console.log(`BLOCKED (HL testnet funds): master ${m!.address} has ${JSON.stringify(bal)}; needs >= $${MIN_XYZ_USD} on the xyz dex. Runbook: ${RUNBOOK}`);

const randCloid = () => `0x${Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("")}` as `0x${string}`;

describe.skipIf(!LIVE)("R10 testnet: signatures are recovered by the server", () => {
  test("approveAgent signed by our master recovers to the master", async () => {
    const { acct } = newAgent();
    const now = Date.now();
    const ap = buildApproval(m!.address, acct.address, now, 2, { net: "testnet", used: new Set() });
    const res = await exchange({ action: ap.action, nonce: now, signature: sigOf(await m!.signTypedData(ap.typedData as any)) });
    if (res.status !== "ok") expect(String(res.response).toLowerCase()).toContain(m!.address.toLowerCase());
  });
  test("an L1 order signed by an unknown agent recovers to that agent", async () => {
    const a = privateKeyToAccount(generatePrivateKey());
    const nonce = Date.now();
    const action = { type: "order", orders: [{ a: 750001, b: true, p: "300", s: "0.05", r: false, t: { limit: { tif: "Alo" } }, c: randCloid() }], grouping: "na" };
    const signer = { address: a.address, signTypedData: (td: any) => a.signTypedData(td) };
    const res = await exchange({ action, nonce, signature: await signL1Action(signer, action, nonce, "testnet"), vaultAddress: null });
    expect(res.status).toBe("err");
    expect(String(res.response).toLowerCase()).toContain(a.address.toLowerCase());
  });
});

describe.skipIf(!LIVE || !funded)("R10 testnet funded flow (BLOCKED until the master is funded)", () => {
  test("approve 2-day agent, valid_until read back in ms, place+cancel, open+close, positions and fills", async () => {
    const { acct, signer } = newAgent();
    const now = Date.now();
    const ap = buildApproval(m!.address, acct.address, now, 2, { net: "testnet", used: new Set() });
    const res = await exchange({ action: ap.action, nonce: now, signature: sigOf(await m!.signTypedData(ap.typedData as any)) });
    expect(res.status).toBe("ok");
    const agents = (await info({ type: "extraAgents", user: m!.address })) as Array<{ address: string; name: string; validUntil: number }>;
    const mine = agents.find((x) => x.address.toLowerCase() === acct.address.toLowerCase());
    expect(mine).toBeDefined();
    expect(Math.abs(Number(mine!.validUntil) - ap.validUntilMs)).toBeLessThan(1000); // unit is ms
    const ad = new HyperliquidAdapter({ net: "testnet", dex: "xyz", master: m!.address, agent: signer });
    const mids = await info({ type: "allMids", dex: "xyz" });
    const px = Number(mids["xyz:TSLA"]);
    const cid = randCloid();
    const rest = await ad.place({ market: "TSLA", side: "buy", usd: 11, leverage: 2, reduceOnly: false, tif: "Alo", limitPx: px * 0.8, clientId: cid });
    expect(rest.ok).toBe(true);
    expect(await ad.cancel("TSLA", cid)).toEqual({ ok: true });
    const since = Date.now() - 1000;
    expect((await ad.place({ market: "TSLA", side: "buy", usd: 12, leverage: 2, reduceOnly: false, tif: "Ioc", clientId: randCloid() })).ok).toBe(true);
    expect((await ad.positions()).find((p) => p.market === "xyz:TSLA")).toBeDefined();
    expect((await ad.place({ market: "TSLA", side: "sell", usd: 20, leverage: 2, reduceOnly: true, tif: "Ioc", clientId: randCloid() })).ok).toBe(true);
    await Bun.sleep(1500);
    expect((await ad.fills(since)).filter((f) => f.market === "xyz:TSLA").length).toBeGreaterThanOrEqual(2);
  }, 60_000);
});

if (!LIVE) test("R10 live testnet skipped (set HL_TESTNET_LIVE=1)", () => expect(LIVE).toBe(false));
