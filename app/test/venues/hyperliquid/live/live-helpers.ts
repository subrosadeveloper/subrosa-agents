// Testnet-only harness. Keys are generated into ~/.subrosa/hl-testnet/ (outside the repo, mode 600) and never printed.
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { hlConfig } from "../../../../src/venues/hyperliquid";
import type { Signer } from "../../../../src/venues/types";

export const LIVE = process.env.HL_TESTNET_LIVE === "1";
export const APP = new URL("../../../../", import.meta.url).pathname;
// Outside every repo and worktree by default, so removing a worktree never deletes a funded test key.
export const SECRETS = process.env.HL_TESTNET_SECRETS ?? join(homedir(), ".subrosa/hl-testnet");
export const API = hlConfig("testnet", "xyz").api; // testnet only, by construction
export const RUNBOOK = "docs/runbooks/hl-testnet-funding.md";

export function assertSecretsIgnored(): void {
  if (!SECRETS.startsWith(APP)) return; // outside the repo: nothing git could pick up
  const r = Bun.spawnSync(["git", "check-ignore", "-q", join(SECRETS, "master.json")], { cwd: APP });
  if (r.exitCode !== 0) throw new Error("app/.secrets is not gitignored: refusing to write keys");
}

function loadOrCreate(name: string): PrivateKeyAccount {
  assertSecretsIgnored();
  mkdirSync(SECRETS, { recursive: true, mode: 0o700 });
  const p = join(SECRETS, `${name}.json`);
  if (!existsSync(p)) { writeFileSync(p, JSON.stringify({ key: generatePrivateKey(), createdAt: new Date().toISOString(), net: "testnet" }), { mode: 0o600 }); }
  chmodSync(p, 0o600);
  return privateKeyToAccount(JSON.parse(readFileSync(p, "utf8")).key);
}

/** Persistent testnet master (so the owner can fund it once). */
export const master = (): PrivateKeyAccount => loadOrCreate("master");
/** A brand-new agent per run (never reused); the address is appended to used-agents.json. */
export function newAgent(): { acct: PrivateKeyAccount; signer: Signer } {
  assertSecretsIgnored();
  mkdirSync(SECRETS, { recursive: true, mode: 0o700 });
  const key = generatePrivateKey();
  const acct = privateKeyToAccount(key);
  const usedP = join(SECRETS, "used-agents.json");
  const used: string[] = existsSync(usedP) ? JSON.parse(readFileSync(usedP, "utf8")) : [];
  used.push(acct.address.toLowerCase());
  writeFileSync(usedP, JSON.stringify(used), { mode: 0o600 });
  writeFileSync(join(SECRETS, `agent-${acct.address.toLowerCase()}.json`), JSON.stringify({ key }), { mode: 0o600 });
  return { acct, signer: { address: acct.address, signTypedData: (td: any) => acct.signTypedData(td) } };
}
export function usedAgents(): Set<string> {
  const p = join(SECRETS, "used-agents.json");
  return new Set(existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : []);
}

export async function info(body: unknown): Promise<any> {
  const r = await fetch(`${API}/info`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return r.json();
}
export async function exchange(body: unknown): Promise<any> {
  const r = await fetch(`${API}/exchange`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const t = await r.text();
  try { return JSON.parse(t); } catch { return { status: "http", code: r.status, text: t }; }
}

/** USDC the master holds on testnet: perp main dex, xyz dex and spot. */
export async function balances(addr: string) {
  const [main, xyz, spot] = await Promise.all([
    info({ type: "clearinghouseState", user: addr }), info({ type: "clearinghouseState", user: addr, dex: "xyz" }), info({ type: "spotClearinghouseState", user: addr }),
  ]);
  const spotUsdc = Number((spot?.balances ?? []).find((b: any) => b.coin === "USDC")?.total ?? 0);
  return { main: Number(main?.marginSummary?.accountValue ?? 0), xyz: Number(xyz?.marginSummary?.accountValue ?? 0), spot: spotUsdc, withdrawableMain: Number(main?.withdrawable ?? 0) };
}

export const sigOf = (hex: `0x${string}`) => ({ r: "0x" + hex.slice(2, 66), s: "0x" + hex.slice(66, 130), v: parseInt(hex.slice(130, 132), 16) });
