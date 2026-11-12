// approveAgent for a fresh, expiring, trade-only agent (R1, R2). The user's MASTER wallet signs `typedData` once;
// the agent key stays in the enclave. Name is random (sbr + 6 base32 chars), never derived from the user.
import { approveAgent, assertFreshAgent } from "../../../../sdk/src/venues/hyperliquid";
import { subrosa } from "../../../../sdk/src/brands/subrosa.config";

export const DAY_MS = 86_400_000;
export const MAX_AGENT_DAYS = subrosa.agentKeyDays.hyperliquid; // 30
const B32 = "abcdefghijklmnopqrstuvwxyz234567";

/** Set of every agent (and master) address ever seen, lowercased. 09 persists it; default is process memory. */
export interface UsedAgents { has(addr: string): boolean; add(addr: string): void }
const processUsed: Set<string> = new Set();

export function randomAgentName(): string {
  const b = crypto.getRandomValues(new Uint8Array(6));
  return "sbr" + Array.from(b, (x) => B32[x & 31]).join("");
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
  const validUntilMs = Math.floor(nowMs + days * DAY_MS);
  if (validUntilMs <= nowMs) throw new Error("expiry must be after now");
  const agentName = randomAgentName();
  const { action, typedData } = approveAgent(
    { agentAddress: agent, agentName, validUntilMs, nonce: nowMs, mainnet: (opts.net ?? "mainnet") === "mainnet" }, nowMs);
  used.add(a);
  used.add(m);
  return { action, typedData, validUntilMs, agentName };
}
