// Staging helpers (app/scripts/staging/*.sh). Keys made here are fresh, in memory, never written or printed.
//   bun tools.ts reporter <dataDir>                       the statements reporter address the dev sealer derives
//   bun tools.ts approve <out.json>                       approveAgent expiry round trip (local sign + verify, then
//                                                         one POST to the Hyperliquid TESTNET exchange; its answer is recorded)
//   bun tools.ts keeper-load <rpc> <stub> <masters> <rate> <secs> <out.json>
//                                                         intents at <rate>/s per master into the CoreWriter stub on the
//                                                         local fork, each settled by a keeper; duplicates must revert
import { join } from "node:path";
import { writeFileSync } from "node:fs";

const appDir = join(import.meta.dir, "../..");
const viem = await import(Bun.resolveSync("viem", appDir));
const acc = await import(Bun.resolveSync("viem/accounts", appDir));
const [cmd, ...args] = process.argv.slice(2);

async function rpc(url: string, method: string, params: unknown[]): Promise<any> {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}

if (cmd === "reporter") {
  const { DevSealer } = await import("../../src/enclave/sealer-dev");
  const { bindKeyRole } = await import("../../src/enclave/keyroles");
  const { reporterSigner } = await import("../../src/enclave/vault");
  const s = bindKeyRole(new DevSealer(args[0]!), "reporter");
  console.log((await reporterSigner(s)).address);
} else if (cmd === "approve") {
  const { buildApproval } = await import("../../src/venues/hyperliquid/approval");
  const master = acc.privateKeyToAccount(acc.generatePrivateKey());
  const agent = acc.privateKeyToAccount(acc.generatePrivateKey()).address;
  const now = Date.now();
  const { action, typedData, validUntilMs, agentName } = buildApproval(master.address, agent, now, 30, { net: "testnet" }) as any;
  const sig = await master.signTypedData(typedData);
  const back = await viem.recoverTypedDataAddress({ ...typedData, signature: sig });
  const m = /^(.*) valid_until (\d+)$/.exec(action.agentName);
  const days = (validUntilMs - now) / 86_400_000;
  const local = {
    recovered: back.toLowerCase() === master.address.toLowerCase(),
    suffix: !!m && Number(m[2]) === validUntilMs && m[1] === agentName,
    millis: validUntilMs > 1e12 && Number.isSafeInteger(validUntilMs),
    window: days >= 25 && days <= 30,
    chain: action.hyperliquidChain === "Testnet",
  };
  const { r, s, v } = viem.parseSignature(sig);
  let venue: { status: number | null; body: string } = { status: null, body: "" };
  try {
    const res = await fetch("https://api.hyperliquid-testnet.xyz/exchange", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, nonce: action.nonce, signature: { r, s, v: Number(v) } }), signal: AbortSignal.timeout(20_000) });
    venue = { status: res.status, body: (await res.text()).slice(0, 300) };
  } catch (e) { venue = { status: null, body: `no answer: ${(e as Error).message}` }; }
  const out = { local, localPass: Object.values(local).every(Boolean), agentNameSuffix: action.agentName.replace(/^.* valid_until/, "<name> valid_until"),
    validDays: Number(days.toFixed(2)), master: master.address, venue };
  writeFileSync(args[0]!, JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out));
} else if (cmd === "keeper-load") {
  const [url, stub, mS, rateS, secsS, outF] = args as [string, string, string, string, string, string];
  const masters = Number(mS), rate = Number(rateS), secs = Number(secsS);
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url) || Number(await rpc(url, "eth_chainId", [])) !== 31337) throw new Error("local chain 31337 only");
  const rnd = () => acc.privateKeyToAccount(acc.generatePrivateKey()).address as string;
  const fund = async (a: string) => { await rpc(url, "anvil_setBalance", [a, "0x56BC75E2D63100000"]); await rpc(url, "anvil_impersonateAccount", [a]); };
  const keeper = rnd(); await fund(keeper);
  const ms: string[] = [];
  const nonces = new Map<string, number>();
  const next = async (a: string) => { const n = nonces.has(a) ? nonces.get(a)! : Number(await rpc(url, "eth_getTransactionCount", [a, "pending"])); nonces.set(a, n + 1); return viem.toHex(n); };
  const send = async (from: string, data: string) => rpc(url, "eth_sendTransaction", [{ from, to: stub, data, gas: "0x30d40", nonce: await next(from) }]);
  const wait = async (h: string) => { for (let i = 0; i < 240; i++) { const r = await rpc(url, "eth_getTransactionReceipt", [h]); if (r) return r; await Bun.sleep(250); } throw new Error(`no receipt ${h}`); };
  const abi = viem.parseAbi(["function bindAccount(address,address)", "function emitIntent(bytes) returns (uint64)", "function settle(address,uint64,bool)", "function settled(address,uint64) view returns (bool)"]);
  for (let i = 0; i < masters; i++) { const m = rnd(); await fund(m); ms.push(m);
    await wait(await send(m, viem.encodeFunctionData({ abi, functionName: "bindAccount", args: [rnd(), keeper] }))); }
  const t0 = Date.now(); const emits: { m: string; h: string; n: number }[] = [];
  const total = rate * secs; const counter = new Map<string, number>();
  for (let k = 0; k < total; k++) {
    const due = t0 + (k * 1000) / rate; const d = due - Date.now(); if (d > 0) await Bun.sleep(d);
    await Promise.all(ms.map(async (m) => { const n = (counter.get(m) ?? 0) + 1; counter.set(m, n);
      emits.push({ m, n, h: await send(m, viem.encodeFunctionData({ abi, functionName: "emitIntent", args: [viem.toHex(`px-update-${n}`)] })) }); }));
  }
  const sentSecs = (Date.now() - t0) / 1000;
  let mined = 0;
  for (const e of emits) if ((await wait(e.h)).status === "0x1") mined++;
  const settles: string[] = [];
  for (const e of emits) settles.push(await send(keeper, viem.encodeFunctionData({ abi, functionName: "settle", args: [e.m, BigInt(e.n), true] })));
  let settledOk = 0; for (const h of settles) if ((await wait(h)).status === "0x1") settledOk++;
  // callback dedupe: settling an already-settled nonce again must revert
  let dupRejected = 0;
  for (const m of ms) { try { await rpc(url, "eth_call", [{ from: keeper, to: stub, data: viem.encodeFunctionData({ abi, functionName: "settle", args: [m, 1n, false] }) }, "latest"]); } catch { dupRejected++; } }
  const out = { masters, ratePerMaster: rate, secs, intents: emits.length, sendSecs: Number(sentSecs.toFixed(2)),
    achievedPerMaster: Number((emits.length / masters / sentSecs).toFixed(2)), mined, settledOk, dupRejected,
    pass: mined === emits.length && settledOk === emits.length && dupRejected === masters && emits.length / masters / sentSecs >= rate * 0.9 };
  writeFileSync(outF, JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out));
} else { console.error("usage: tools.ts reporter|approve|keeper-load ..."); process.exit(1); }
