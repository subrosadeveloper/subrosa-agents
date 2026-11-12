// Relayer client (todo 11). Codes: bad_sig expired nonce_used sim_revert bad_args region busy rpc_down runway_empty,
// and resign_needed, which means an earlier action in the queue failed and this one was not sent.
import type { Hex } from "viem";
import { service } from "./env";

export const RESIGN_MESSAGE = "sign again; your earlier action did not go through";

export interface RelayResult { ok: boolean; id?: string; state?: string; txHash?: Hex; code?: string; message?: string; selfSubmit?: boolean }

export function describeCode(code: string | undefined): string {
  switch (code) {
    case "resign_needed": return RESIGN_MESSAGE;
    case "expired": return "That signature ran out of time. Sign again.";
    case "nonce_used": return "That signature was already used. Sign again.";
    case "bad_sig": return "The signature did not match. Sign again.";
    case "sim_revert": return "The chain would reject this call, so it was not sent.";
    case "region": return "Not available in your region. Exit still works.";
    case "busy": case "runway_empty": return "The relayer is not taking new accounts right now. Try again later.";
    case "rpc_down": return "The relayer cannot reach the chain. You can send the same signature yourself.";
    default: return "The relayer did not accept this.";
  }
}

const jsonBig = (o: unknown) => JSON.stringify(o, (_k, v) => (typeof v === "bigint" ? v.toString() : v));

export async function relay(kind: "open" | "withdraw" | "revoke" | "venueAccount", args: unknown, sig: Hex): Promise<RelayResult> {
  let res: Response;
  try {
    res = await fetch(`${service("relayer")}/v1/relay`, { method: "POST", headers: { "content-type": "application/json" }, body: jsonBig({ kind, args, sig }), credentials: "omit", referrerPolicy: "no-referrer" });
  } catch {
    return { ok: false, code: "unreachable", message: "The relayer is not reachable.", selfSubmit: true };
  }
  const j = (await res.json().catch(() => ({}))) as { id?: string; state?: string; txHash?: Hex; code?: string; hint?: string };
  if (res.ok) return { ok: true, id: j.id, state: j.state, txHash: j.txHash, selfSubmit: j.hint === "self-submit" };
  return { ok: false, code: j.code ?? "error", message: describeCode(j.code), selfSubmit: j.hint === "self-submit" || res.status >= 500 };
}

export async function track(id: string, opts: { tries?: number; delayMs?: number } = {}): Promise<RelayResult> {
  const tries = opts.tries ?? 60, delay = opts.delayMs ?? 1000;
  for (let i = 0; i < tries; i++) {
    let j: { state?: string; txHash?: Hex; code?: string; message?: string };
    try {
      const r = await fetch(`${service("relayer")}/v1/relay/${id}`, { credentials: "omit", referrerPolicy: "no-referrer" });
      j = (await r.json()) as typeof j;
    } catch { return { ok: false, id, code: "unreachable", message: "Lost contact with the relayer.", selfSubmit: true }; }
    if (j.state === "mined") return { ok: true, id, state: "mined", txHash: j.txHash };
    if (j.state === "failed") return { ok: false, id, state: "failed", code: j.code, message: j.code === "resign_needed" ? RESIGN_MESSAGE : describeCode(j.code), selfSubmit: true };
    await new Promise((r) => setTimeout(r, delay));
  }
  // accepted but not mined in time: the user can always send it from their own wallet
  return { ok: false, id, code: "timeout", message: "Still waiting. Check back or send the signature yourself.", selfSubmit: true };
}
