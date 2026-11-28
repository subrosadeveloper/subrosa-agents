// Local stand-in for the venues' public APIs and for a relayer, used only by the exit tests (never a real venue).
// Response shapes follow the recorded docs (Hyperliquid /info + /exchange, the relayer's /v1/relay). Withdrawals are
// accepted only when the signature recovers to the account's master, exactly as the venue checks it, and then zero the
// mock balance.
//   bun mock-venues.ts <port> <state.json>   (state: { hl: {addr: "12.5"}, hlDex: {xyz: {addr: "500.0" | {withdrawable, accountValue}}},
//     spot: {addr: [{coin, token, total, hold}]}, perpDexs: [null, {name}...] (default null, xyz, mkts), collateral: {dex: token id} (default 0),
//     failType: {"<info type>": <HTTP status>} })
// The relayer part submits withdrawBySig / revokeBySig to MOCK_RPC from the unlocked MOCK_RELAY_FROM account.
import { recoverTypedDataAddress, encodeFunctionData, parseAbi } from "../../../../sdk/node_modules/viem/_esm/index.js";
import { withdraw3TypedData } from "../../../../sdk/src/venues/hyperliquid";
import { sendAssetTypedData, usdClassTransferTypedData } from "../../../../web/src/wiring/exit-hl";

const [port, stateFile] = [Number(process.argv[2]), process.argv[3]];
const state: any = JSON.parse(await Bun.file(stateFile).text());
state.hl ??= {}; state.hlDex ??= {};
const log: string[] = [];
const relays: Record<string, { state: string; txHash?: string }> = {};
const lc = (s: string) => String(s).toLowerCase();
const sends: Record<string, string>[] = [];
const acct = (v: any): { withdrawable: string; accountValue: string } =>
  v === undefined ? { withdrawable: "0.0", accountValue: "0.0" } : typeof v === "string" ? { withdrawable: v, accountValue: v } : v;
const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
const ABI = parseAbi(["function withdrawBySig(address,address,address,uint256,uint256,bytes)", "function revokeBySig(address,uint256,bytes)"]);
const rpc = async (method: string, params: unknown[]) => {
  const r = await fetch(process.env.MOCK_RPC!, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  return (await r.json()) as any;
};

Bun.serve({ port, hostname: "127.0.0.1", async fetch(req) {
  const u = new URL(req.url);
  const body: any = req.method === "POST" ? await req.json().catch(() => ({})) : {};
  log.push(`${req.method} ${u.pathname}${u.search}`);
  if (u.pathname === "/log") return j(log);
  if (u.pathname === "/control") { Object.assign(state, body); return j({ ok: true }); }
  // state.fail: { "<path>": <HTTP status> } answers that status (a rate limit, an outage) for that path
  if (state.fail?.[u.pathname]) return j({ error: "injected failure" }, Number(state.fail[u.pathname]));
  // HIP-3 dexes keep their own clearinghouse (dex "" or absent = the main dex). A value is "12.5" (all free) or
  // { withdrawable, accountValue } (accountValue above withdrawable = margin held by open positions).
  if (u.pathname === "/info" && state.failType?.[body.type]) return j({ error: "injected failure" }, Number(state.failType[body.type]));
  if (u.pathname === "/info" && body.type === "perpDexs") return j(state.perpDexs ?? [null, { name: "xyz" }, { name: "mkts" }]);
  if (u.pathname === "/info" && body.type === "meta") return j({ universe: [], collateralToken: state.collateral?.[body.dex] ?? 0 });
  // P-I-01: HyperCore spot balances
  if (u.pathname === "/info" && body.type === "spotClearinghouseState") return j({ balances: state.spot?.[lc(body.user)] ?? [] });
  if (u.pathname === "/info" && body.type === "clearinghouseState") {
    if (body.dex && state.failDex?.[body.dex]) return j({ error: "injected failure" }, Number(state.failDex[body.dex]));
    const a = acct(body.dex ? state.hlDex[body.dex]?.[lc(body.user)] : state.hl[lc(body.user)]);
    return j({ withdrawable: a.withdrawable, marginSummary: { accountValue: a.accountValue }, assetPositions: [] });
  }
  if (u.pathname === "/exchange") {
    const a = body.action;
    const s = body.signature;
    const sig = `${s.r}${s.s.slice(2)}${s.v.toString(16).padStart(2, "0")}`;
    if (a.type === "usdClassTransfer") {
      // spot -> perp of the signer's own account (the venue moves the signer's own balance; there is no destination)
      const { typedData } = usdClassTransferTypedData({ amountUsd: a.amount, time: a.nonce, mainnet: a.hyperliquidChain === "Mainnet" });
      const who = lc(await recoverTypedDataAddress({ ...(typedData as any), signature: sig as any }));
      sends.push({ signer: who, type: "usdClassTransfer", toPerp: String(a.toPerp), amount: a.amount });
      const bals: any[] = (state.spot ??= {})[who] ?? [];
      const u0 = bals.find((b) => b.token === 0);
      if (a.toPerp !== true || !u0 || Number(u0.total) - Number(u0.hold) < Number(a.amount)) return j({ status: "err", response: "Insufficient balance." });
      u0.total = String(Number(u0.total) - Number(a.amount));
      const to = acct(state.hl[who]);
      state.hl[who] = { withdrawable: String(Number(to.withdrawable) + Number(a.amount)), accountValue: String(Number(to.accountValue) + Number(a.amount)) };
      return j({ status: "ok", response: { type: "default" } });
    }
    if (a.type === "sendAsset") {
      // the venue checks the signature against the account: only the master itself can move its own margin
      const { typedData } = sendAssetTypedData({ master: a.destination, sourceDex: a.sourceDex, destinationDex: a.destinationDex, amountUsd: a.amount, time: a.nonce, mainnet: a.hyperliquidChain === "Mainnet" });
      const who = lc(await recoverTypedDataAddress({ ...(typedData as any), signature: sig as any }));
      sends.push({ signer: who, destination: lc(a.destination), sourceDex: a.sourceDex, destinationDex: a.destinationDex, amount: a.amount, token: a.token });
      const src = a.sourceDex ? (state.hlDex[a.sourceDex] ??= {}) : state.hl;
      const from = acct(src[who]);
      if (!(who in src) || Number(from.withdrawable) < Number(a.amount)) return j({ status: "err", response: "Insufficient balance." });
      const dst = a.destinationDex ? (state.hlDex[a.destinationDex] ??= {}) : state.hl;
      const to = acct(dst[lc(a.destination)]);
      src[who] = { withdrawable: String(Number(from.withdrawable) - Number(a.amount)), accountValue: String(Number(from.accountValue) - Number(a.amount)) };
      dst[lc(a.destination)] = { withdrawable: String(Number(to.withdrawable) + Number(a.amount)), accountValue: String(Number(to.accountValue) + Number(a.amount)) };
      return j({ status: "ok", response: { type: "default" } });
    }
    const { typedData } = withdraw3TypedData({ destination: a.destination, amountUsd: a.amount, time: a.time, mainnet: a.hyperliquidChain === "Mainnet" });
    const who = lc(await recoverTypedDataAddress({ ...(typedData as any), signature: sig as any }));
    if (!(who in state.hl) || Number(acct(state.hl[who]).withdrawable) < Number(a.amount)) return j({ status: "err", response: "User or API Wallet does not exist." });
    const left = acct(state.hl[who]);
    state.hl[who] = { withdrawable: "0.0", accountValue: String(Number(left.accountValue) - Number(left.withdrawable)) };
    return j({ status: "ok", response: { type: "default" } });
  }
  if (u.pathname === "/hl-sends") return j(sends);
  if (u.pathname === "/v1/relay" && req.method === "POST") {
    if (state.relayDown) return j({ code: "rpc_down" }, 503);
    const a = body.args;
    const data = body.kind === "withdraw"
      ? encodeFunctionData({ abi: ABI, functionName: "withdrawBySig", args: [a.vault, a.token, a.to, BigInt(a.amount), BigInt(a.deadline), body.sig] })
      : encodeFunctionData({ abi: ABI, functionName: "revokeBySig", args: [a.vault, BigInt(a.deadline), body.sig] });
    const id = "0x" + Bun.hash(data).toString(16);
    const r = await rpc("eth_sendTransaction", [{ from: process.env.MOCK_RELAY_FROM, to: process.env.MOCK_FACTORY, data }]);
    if (!r.result) { console.error("relay send failed", JSON.stringify(r)); relays[id] = { state: "failed" }; return j({ id, state: "failed" }, 202); }
    let rc: any = { result: null };
    for (let k = 0; k < 40 && !rc.result; k++) { rc = await rpc("eth_getTransactionReceipt", [r.result]); if (!rc.result) await Bun.sleep(100); }
    if (rc.result?.status !== "0x1") console.error("relay tx not ok", JSON.stringify(rc));
    relays[id] = { state: rc.result?.status === "0x1" ? "mined" : "failed", txHash: r.result };
    return j({ id, state: "queued" }, 202);
  }
  if (u.pathname.startsWith("/v1/relay/")) return j(relays[u.pathname.slice(10)] ?? { code: "not_found" }, relays[u.pathname.slice(10)] ? 200 : 404);
  return j({ error: "not found" }, 404);
} });
console.log(`mock venues on ${port}`);
