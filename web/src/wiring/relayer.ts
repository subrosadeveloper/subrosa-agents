// Relayer client (todo 11). Codes: bad_sig expired nonce_used sim_revert bad_args busy dust rpc_down runway_empty,
// and resign_needed, which means an earlier action in the queue failed and this one was not sent.
import type { Address, Hex } from "viem";
import { service } from "./env";
import { REGION_REFUSAL, isRegionRefusal } from "./region";

export const RESIGN_MESSAGE = "sign again; your earlier action did not go through";

export interface RelayResult { ok: boolean; id?: string; state?: string; txHash?: Hex; code?: string; message?: string; selfSubmit?: boolean }

export function describeCode(code: string | undefined): string {
  switch (code) {
    case "resign_needed": return RESIGN_MESSAGE;
    case "expired": return "That signature ran out of time. Sign again.";
    case "nonce_used": return "That signature was already used. Sign again.";
    case "bad_sig": return "The signature did not match. Sign again.";
    case "sim_revert": return "The chain would reject this call, so it was not sent.";
    case "busy": case "runway_empty": return "The relayer is not taking new accounts right now. Try again later.";
    case "dust": return "This vault holds too small an amount for the relayer to move. Send it yourself if you want it.";
    case "no_value": return "The relayer found nothing that this step would move. Send it yourself if you still want it.";
    case "not_relayed": return "The relayer does not pay for this step. Send it yourself if you want it.";
    case "too_costly": return "This step needs more gas than the relayer pays. Send it yourself if you want it.";
    case "reverted": return "The chain rejected this call. Nothing moved.";
    case "rpc_down": return "The relayer cannot reach the chain. You can send the same signature yourself.";
    default: return "The relayer did not accept this.";
  }
}

const jsonBig = (o: unknown) => JSON.stringify(o, (_k, v) => (typeof v === "bigint" ? v.toString() : v));

/** r2-r2_web_exit-02: every relayer request (headers and body) is cut off after RELAYER_FETCH_MS, whatever the
 *  network does, so a dead or hanging relayer costs the exit seconds, never minutes. */
export const RELAYER_FETCH_MS = 10_000;
async function timedJson(url: string, init: RequestInit, ms: number): Promise<{ res: Response; j: unknown }> {
  const ac = new AbortController();
  let t: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, rej) => { t = setTimeout(() => { ac.abort(); rej(new Error("timeout")); }, ms); });
  const work = (async () => {
    const res = await fetch(url, { ...init, signal: ac.signal });
    return { res, j: await res.json().catch((e) => { if (ac.signal.aborted) throw e; return {}; }) };
  })();
  work.catch(() => {});
  try { return await Promise.race([work, timeout]); } finally { clearTimeout(t); }
}

/** The relayer's kinds (app/src/relayer/calls.ts). `bind` submits bindHyperCoreAccountBySig: the owner names the vault's
 *  HyperCore account and its registrar (D47, store-only); args { vault, hlAccount, registrar, deadline }. */
export type RelayKind = "open" | "withdraw" | "revoke" | "bind" | "venueAccount";
export interface BindArgs { vault: Address; hlAccount: Address; registrar: Address; deadline: bigint }
export const relayBind = (args: BindArgs, sig: Hex, opts: { timeoutMs?: number } = {}) => relay("bind", args, sig, opts);

export async function relay(kind: RelayKind, args: unknown, sig: Hex, opts: { timeoutMs?: number } = {}): Promise<RelayResult> {
  let res: Response, j: { id?: string; state?: string; txHash?: Hex; code?: string; hint?: string };
  try {
    ({ res, j } = (await timedJson(`${service("relayer")}/v1/relay`, { method: "POST", headers: { "content-type": "application/json" }, body: jsonBig({ kind, args, sig }), credentials: "omit", referrerPolicy: "no-referrer" }, opts.timeoutMs ?? RELAYER_FETCH_MS)) as { res: Response; j: typeof j });
  } catch {
    return { ok: false, code: "unreachable", message: "The relayer is not reachable.", selfSubmit: true };
  }
  if (res.ok) return { ok: true, id: j.id, state: j.state, txHash: j.txHash, selfSubmit: j.hint === "self-submit" };
  if (isRegionRefusal(res.status, j)) return { ok: false, code: "region", message: REGION_REFUSAL, selfSubmit: false }; // spec B§10, open only
  return { ok: false, code: j.code ?? "error", message: describeCode(j.code), selfSubmit: j.hint === "self-submit" || res.status >= 500 };
}

export async function track(id: string, opts: { tries?: number; delayMs?: number; timeoutMs?: number } = {}): Promise<RelayResult> {
  const tries = opts.tries ?? 60, delay = opts.delayMs ?? 1000;
  for (let i = 0; i < tries; i++) {
    let j: { state?: string; txHash?: Hex; code?: string; message?: string };
    try {
      j = (await timedJson(`${service("relayer")}/v1/relay/${id}`, { credentials: "omit", referrerPolicy: "no-referrer" }, opts.timeoutMs ?? RELAYER_FETCH_MS)).j as typeof j;
    } catch { return { ok: false, id, code: "unreachable", message: "Lost contact with the relayer.", selfSubmit: true }; }
    if (j.state === "mined") return { ok: true, id, state: "mined", txHash: j.txHash };
    if (j.state === "failed") return { ok: false, id, state: "failed", code: j.code, message: j.code === "resign_needed" ? RESIGN_MESSAGE : describeCode(j.code), selfSubmit: true };
    await new Promise((r) => setTimeout(r, delay));
  }
  // accepted but not mined in time: the user can always send it from their own wallet
  return { ok: false, id, code: "timeout", message: "Still waiting. Check back or send the signature yourself.", selfSubmit: true };
}
