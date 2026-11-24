// approveAgent for a fresh, expiring, trade-only agent (R1, R2). The user's MASTER wallet signs `typedData` once;
// the agent key stays in the enclave. RC11: the name is public (extraAgents, explorer), so it carries no constant
// tag and is never derived from the user: random length and characters. Validity is jittered across 25-30 days at
// a random millisecond, so neither the name nor validUntil - approval time marks a Subrosa master.
import { approveAgent, assertFreshAgent } from "../../../../sdk/src/venues/hyperliquid";
import { subrosa } from "../../../../sdk/src/brands/subrosa.config";

export const DAY_MS = 86_400_000;
export const MAX_AGENT_DAYS = subrosa.agentKeyDays.hyperliquid; // 30
const ALNUM = "abcdefghijklmnopqrstuvwxyz0123456789";
export const NAME_MIN_LEN = 5;
export const NAME_MAX_LEN = 12;
/** Validity for a full-length key is drawn from [MIN_JITTER_FRACTION * days, days] (30 days: 25 to 30). */
export const MIN_JITTER_FRACTION = 25 / 30;

/** Uniform integer in [0, n) from the CSPRNG (53 bits, no modulo bias worth measuring). */
function randInt(n: number): number {
  const w = crypto.getRandomValues(new Uint32Array(2));
  return Math.floor(((w[0]! * 2 ** 21 + (w[1]! >>> 11)) / 2 ** 53) * n);
}

/** Set of every agent (and master) address ever seen, lowercased. 09 persists it; default is process memory. */
export interface UsedAgents { has(addr: string): boolean; add(addr: string): void }
const processUsed: Set<string> = new Set();

export function randomAgentName(): string {
  const len = NAME_MIN_LEN + randInt(NAME_MAX_LEN - NAME_MIN_LEN + 1);
  let out = "";
  for (let i = 0; i < len; i++) out += ALNUM[randInt(ALNUM.length)];
  return out;
}

/** validUntil for an approval at nowMs: uniform over [now + MIN_JITTER_FRACTION * days, now + days]. */
export function jitteredValidUntil(nowMs: number, days: number): number {
  const hi = days * DAY_MS, lo = Math.ceil(hi * MIN_JITTER_FRACTION);
  return Math.floor(nowMs + lo + randInt(Math.max(1, Math.floor(hi - lo) + 1)));
}

export function buildApproval(
  master: `0x${string}`, agent: `0x${string}`, nowMs: number, days = MAX_AGENT_DAYS,
  opts: { net?: "mainnet" | "testnet"; used?: UsedAgents } = {},
): { action: unknown; typedData: unknown; validUntilMs: number; agentName: string } {
  const used = opts.used ?? processUsed;
  const m = master.toLowerCase(), a = agent.toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(m) || !/^0x[0-9a-f]{40}$/.test(a)) throw new Error("bad address");
  if (a === m) throw new Error("agent must differ from master");
  if (/^0x0{40}$/.test(a)) throw new Error("zero agent address");
  assertFreshAgent(a as `0x${string}`, used as unknown as Set<string>);
  if (!Number.isFinite(days) || days <= 0) throw new Error("expiry must be after now");
  if (days > MAX_AGENT_DAYS) throw new Error(`expiry beyond ${MAX_AGENT_DAYS} days`);
  const validUntilMs = Math.min(jitteredValidUntil(nowMs, days), Math.floor(nowMs + days * DAY_MS));
  if (validUntilMs <= nowMs) throw new Error("expiry must be after now");
  const agentName = randomAgentName();
  const { action, typedData } = approveAgent(
    { agentAddress: agent, agentName, validUntilMs, nonce: nowMs, mainnet: (opts.net ?? "mainnet") === "mainnet" }, nowMs);
  used.add(a);
  used.add(m);
  return { action, typedData, validUntilMs, agentName };
}

/** The approval for the agent of (master, t), rebuilt the same from the same inputs: the enclave keeps nothing
 *  between the request and the activation. `entropy` (31+ secret bytes, a PRF output) fixes the public name and the
 *  validity, so both still look random and neither is derived from anything public (RC11). */
export function buildApprovalAt(master: `0x${string}`, agent: `0x${string}`, tMs: number, entropy: Uint8Array, net: "mainnet" | "testnet", days = MAX_AGENT_DAYS):
  { action: unknown; typedData: unknown; validUntilMs: number; agentName: string } {
  const m = master.toLowerCase(), a = agent.toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(m) || !/^0x[0-9a-f]{40}$/.test(a)) throw new Error("bad address");
  if (a === m) throw new Error("agent must differ from master");
  if (/^0x0{40}$/.test(a)) throw new Error("zero agent address");
  if (entropy.length < 31) throw new Error("entropy too short");
  if (!Number.isSafeInteger(tMs) || tMs <= 0) throw new Error("bad time");
  if (!Number.isFinite(days) || days <= 0 || days > MAX_AGENT_DAYS) throw new Error(`expiry must be within ${MAX_AGENT_DAYS} days`);
  const len = NAME_MIN_LEN + (entropy[0]! % (NAME_MAX_LEN - NAME_MIN_LEN + 1));
  let agentName = "";
  for (let i = 0; i < len; i++) agentName += ALNUM[((entropy[1 + 2 * i]! << 8) | entropy[2 + 2 * i]!) % ALNUM.length];
  let x = 0;
  for (let i = 25; i < 31; i++) x = x * 256 + entropy[i]!;
  const hi = days * DAY_MS, lo = Math.ceil(hi * MIN_JITTER_FRACTION);
  const validUntilMs = Math.min(tMs + lo + (x % (Math.floor(hi - lo) + 1)), Math.floor(tMs + hi));
  const { action, typedData } = approveAgent({ agentAddress: agent, agentName, validUntilMs, nonce: tMs, mainnet: net === "mainnet" }, tMs);
  return { action, typedData, validUntilMs, agentName };
}
