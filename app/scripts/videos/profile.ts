// Writes the web app's fork profile: the contracts.json shape (src/generated/contracts.json) for chain 31337, filled from
// the fork run's deployment file plus the real USDC address the fork holds.
//   bun app/scripts/videos/profile.ts <deployments/31337.json> <forkBlock> <out.json>
// Deploy blocks are set to <forkBlock> + 1: every vault the clips use is opened on the fork, so vault discovery never
// pages pre-fork history through the public RPC.
import { readFileSync, writeFileSync } from "node:fs";

const [src, block, out] = process.argv.slice(2);
if (!src || !block || !out) { console.error("usage: profile.ts <deployments.json> <forkBlock> <out.json>"); process.exit(1); }
const d = JSON.parse(readFileSync(src, "utf8")) as { chainId: number; addresses: Record<string, string> };
if (d.chainId !== 31337) { console.error(`profile.ts: chain ${d.chainId} is not 31337`); process.exit(1); }
const need = ["AgentRegistry", "AgentVaultFactory", "AgentVaultImplementation", "ReceiptBoard", "SubscriptionRouter"];
// adapters are deployed but not listed on Elysium (D45); 0x is not deployed there, so each one is copied only when present
const keep = [...need, ...["UniswapV4Adapter", "UniswapV3Adapter", "ZeroExAdapter"].filter((k) => d.addresses[k])];
const addresses: Record<string, string> = { USDC: "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65" };
for (const k of keep) { if (!d.addresses[k] && need.includes(k)) { console.error(`profile.ts: ${k} missing`); process.exit(1); } addresses[k] = d.addresses[k]; }
const b = Number(block) + 1;
const blocks = Object.fromEntries(keep.map((k) => [k, b]));
writeFileSync(out, JSON.stringify({ "31337": { chainId: 31337, addresses, blocks, codehash: {}, commit: "fork" } }, null, 2) + "\n");
console.log(`profile: ${keep.length} contracts, scan from block ${b}`);
