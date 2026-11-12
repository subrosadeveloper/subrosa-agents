// Writes the web app's fork profile: the contracts.json shape (src/generated/contracts.json) for chain 31337, filled from
// the fork run's deployment file plus the real USDG and TSLA addresses the fork holds.
//   bun scripts/videos/profile.ts <deployments/31337.json> <forkBlock> <out.json>
// Deploy blocks are set to <forkBlock> + 1: every vault the clips use is opened on the fork, so vault discovery never
// pages pre-fork history through the public RPC.
import { readFileSync, writeFileSync } from "node:fs";

const [src, block, out] = process.argv.slice(2);
if (!src || !block || !out) { console.error("usage: profile.ts <deployments.json> <forkBlock> <out.json>"); process.exit(1); }
const d = JSON.parse(readFileSync(src, "utf8")) as { chainId: number; addresses: Record<string, string> };
if (d.chainId !== 31337) { console.error(`profile.ts: chain ${d.chainId} is not 31337`); process.exit(1); }
const keep = ["AgentRegistry", "AgentVaultFactory", "AgentVaultImplementation", "ReceiptBoard", "SubscriptionRouter", "UniswapV4Adapter", "UniswapV3Adapter", "ZeroExAdapter", "LighterGateway", "ArcusGateway"];
const addresses: Record<string, string> = { USDG: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" };
for (const k of keep) { if (!d.addresses[k]) { console.error(`profile.ts: ${k} missing`); process.exit(1); } addresses[k] = d.addresses[k]; }
const b = Number(block) + 1;
const blocks = Object.fromEntries(keep.map((k) => [k, b]));
writeFileSync(out, JSON.stringify({ "31337": { chainId: 31337, addresses, blocks, codehash: {}, commit: "fork" } }, null, 2) + "\n");
console.log(`profile: ${keep.length} contracts, scan from block ${b}`);
