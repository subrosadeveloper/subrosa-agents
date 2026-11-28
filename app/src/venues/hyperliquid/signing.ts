// L1-action signing (orders, cancels): msgpack(action) ‖ nonce u64 BE ‖ vault flag (‖ vault) → keccak →
// phantom agent {source: "a" mainnet | "b" testnet, connectionId} under domain Exchange/1/1337/0x0.
// Matches hyperliquid-python-sdk `sign_l1_action` byte for byte (test/fixtures/hl/vectors.json).
// Guard (R4, R5): the agent signer can only sign HL_AGENT_ACTIONS types and never anything carrying a `builder` key.
import { encode } from "@msgpack/msgpack";
import { keccak256, toHex, hexToBytes, type Hex } from "viem";
import { HL_AGENT_ACTIONS } from "../../../../sdk/src/venues/hyperliquid";
import type { AgentSigner } from "../types";
import type { HlNet } from "./config";

const AGENT_TYPES: ReadonlySet<string> = new Set(HL_AGENT_ACTIONS);

export class ForbiddenActionError extends Error {}

/** Deep-scans for a `builder` key anywhere in the action (no builder code, master plan "Not doing"). */
export function containsBuilder(x: unknown): boolean {
  if (Array.isArray(x)) return x.some(containsBuilder);
  if (x && typeof x === "object") {
    for (const [k, v] of Object.entries(x)) if (k.toLowerCase().includes("builder") || containsBuilder(v)) return true;
  }
  return false;
}

export function assertAgentAction(action: unknown): void {
  const t = (action as { type?: unknown } | null)?.type;
  if (typeof t !== "string" || !AGENT_TYPES.has(t)) throw new ForbiddenActionError(`agent may not sign action type ${String(t)}`);
  if (containsBuilder(action)) throw new ForbiddenActionError("builder fields are never allowed");
}

export function actionHash(action: unknown, nonce: number, vault: `0x${string}` | null = null, expiresAfter: number | null = null): Hex {
  const packed = encode(action, { ignoreUndefined: true });
  const parts: number[] = Array.from(packed);
  const n = BigInt(nonce);
  for (let i = 7; i >= 0; i--) parts.push(Number((n >> BigInt(i * 8)) & 0xffn));
  if (vault === null) parts.push(0);
  else { parts.push(1); parts.push(...hexToBytes(vault)); }
  if (expiresAfter !== null) {
    parts.push(0);
    const e = BigInt(expiresAfter);
    for (let i = 7; i >= 0; i--) parts.push(Number((e >> BigInt(i * 8)) & 0xffn));
  }
  return keccak256(new Uint8Array(parts));
}

export function l1TypedData(hash: Hex, net: HlNet) {
  return {
    domain: { name: "Exchange", version: "1", chainId: 1337, verifyingContract: "0x0000000000000000000000000000000000000000" as const },
    types: { Agent: [{ name: "source", type: "string" }, { name: "connectionId", type: "bytes32" }] },
    primaryType: "Agent" as const,
    message: { source: net === "mainnet" ? "a" : "b", connectionId: hash },
  };
}

export function splitSig(sig: Hex): { r: string; s: string; v: number } {
  if (sig.length !== 132) throw new Error("bad signature length");
  let v = parseInt(sig.slice(130, 132), 16);
  if (v < 27) v += 27;
  return { r: "0x" + sig.slice(2, 66), s: "0x" + sig.slice(66, 130), v };
}

/** Signs an L1 action with the agent. Throws before signing for any non-agent action type (R5) or builder field (R4).
 *  An enclave trading key (L1Signer, P-G-01) runs the same checks again inside itself. */
export async function signL1Action(agent: AgentSigner, action: unknown, nonce: number, net: HlNet, vault: `0x${string}` | null = null): Promise<{ r: string; s: string; v: number }> {
  assertAgentAction(action);
  if ("signL1Action" in agent) return agent.signL1Action(action, nonce, net, vault);
  return splitSig(await agent.signTypedData(l1TypedData(actionHash(action, nonce, vault), net)));
}

export { toHex };
