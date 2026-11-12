// R11 (testnet live, same gating): an APPROVED agent signs withdraw3, usdSend, spotSend and sendAsset for the master's
// account; each must be rejected and the master balance unchanged. Responses go to
// test/fixtures/hl/agent-withdraw-rejections.json. Until this has passed once, chain-facts keeps it in VERIFY.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { buildApproval } from "../../../../src/venues/hyperliquid";
import { LIVE, APP, RUNBOOK, balances, exchange, master, newAgent, sigOf } from "./live-helpers";

const m = LIVE ? master() : null;
const bal = m ? await balances(m.address) : null;
const funded = !!bal && bal.main + bal.spot + bal.xyz >= 5;
if (LIVE && !funded) console.log(`BLOCKED (HL testnet funds): R11 needs a funded master ${m!.address}. Runbook: ${RUNBOOK}`);

const CHAIN = "0x66eee";
const domain = { name: "HyperliquidSignTransaction", version: "1", chainId: Number(CHAIN), verifyingContract: "0x0000000000000000000000000000000000000000" as const };
const USDC = "USDC:0xeb62eee3685fc4c43992febcd9e75443"; // testnet spot USDC token id (from spotMeta)
type U = { action: Record<string, unknown>; pt: string; types: Array<[string, string]> };
// Built by hand for this test only; the adapter cannot emit any of these.
function userSigned(kind: string, dest: `0x${string}`, t: number): U {
  const base = { signatureChainId: CHAIN, hyperliquidChain: "Testnet" };
  const amt: Array<[string, string]> = [["hyperliquidChain", "string"], ["destination", "string"], ["amount", "string"], ["time", "uint64"]];
  if (kind === "withdraw3") return { action: { type: kind, ...base, destination: dest, amount: "1", time: t }, pt: "HyperliquidTransaction:Withdraw", types: amt };
  if (kind === "usdSend") return { action: { type: kind, ...base, destination: dest, amount: "1", time: t }, pt: "HyperliquidTransaction:UsdSend", types: amt };
  if (kind === "spotSend") return { action: { type: kind, ...base, destination: dest, token: USDC, amount: "1", time: t }, pt: "HyperliquidTransaction:SpotSend",
    types: [["hyperliquidChain", "string"], ["destination", "string"], ["token", "string"], ["amount", "string"], ["time", "uint64"]] };
  return { action: { type: "sendAsset", ...base, destination: dest, sourceDex: "", destinationDex: "", token: USDC, amount: "1", fromSubAccount: "", nonce: t }, pt: "HyperliquidTransaction:SendAsset",
    types: [["hyperliquidChain", "string"], ["destination", "string"], ["sourceDex", "string"], ["destinationDex", "string"], ["token", "string"], ["amount", "string"], ["fromSubAccount", "string"], ["nonce", "uint64"]] };
}

describe.skipIf(!LIVE || !funded)("R11 agent cannot withdraw (testnet; BLOCKED until the master is funded)", () => {
  test("withdraw3, usdSend, spotSend, sendAsset signed by the approved agent are all rejected; balance unchanged", async () => {
    const { acct } = newAgent();
    const now = Date.now();
    const ap = buildApproval(m!.address, acct.address, now, 2, { net: "testnet", used: new Set() });
    expect((await exchange({ action: ap.action, nonce: now, signature: sigOf(await m!.signTypedData(ap.typedData as any)) })).status).toBe("ok");
    const before = await balances(m!.address);
    const out: Record<string, unknown> = {};
    let t = Date.now();
    for (const kind of ["withdraw3", "usdSend", "spotSend", "sendAsset"]) {
      const u = userSigned(kind, acct.address, ++t);
      const message = Object.fromEntries(u.types.map(([n, ty]) => [n, ty === "uint64" ? BigInt(u.action[n] as number) : u.action[n]]));
      const sig = await acct.signTypedData({ domain, types: { [u.pt]: u.types.map(([name, type]) => ({ name, type })) }, primaryType: u.pt, message } as any);
      const res = await exchange({ action: u.action, nonce: t, signature: sigOf(sig) });
      out[kind] = res;
      expect(res.status).not.toBe("ok");
    }
    await Bun.sleep(1500);
    expect(await balances(m!.address)).toEqual(before);
    await Bun.write(join(APP, "test/fixtures/hl/agent-withdraw-rejections.json"), JSON.stringify({ _recorded: `${new Date().toISOString()} testnet`, data: out }, null, 1));
  }, 60_000);
});

if (!LIVE) test("R11 live testnet skipped (set HL_TESTNET_LIVE=1)", () => expect(LIVE).toBe(false));
