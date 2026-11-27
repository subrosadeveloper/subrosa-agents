// One-click exit (R5, R6, R7). Order: (1) revokeBySig for every vault, (2) withdrawBySig of every token balance to the
// address the user typed, (3) venue close and withdrawals signed by the master, (4) venue key revokes. Each step is
// independent: a failure is reported and the next step still runs. Nothing here reads the region API, the enclave's
// state, the statements API or the kill switch to decide anything; the exit needs the chain, the master keys, and
// either the relayer or the user's own wallet.
import { isAddress, type Address, type Hex } from "viem";
import { revokeTypedData, withdrawTypedData } from "../../../sdk/src/vault";
import { withdraw3TypedData } from "../../../sdk/src/venues/hyperliquid";
import { HL_DEX_NAME, HL_EXIT_DEXES, parseHlState, sendAssetTypedData, usdUnits, type HlDexState } from "./exit-hl";
import { ChainMismatch, contractsFor, tokensFor } from "./contracts";
import { callData, ownerNonce, publicClient, tokenBalance, vaultsOf } from "./factory";
import { hlApi, hlMainnet } from "./env";
import { relay, track, type RelayResult } from "./relayer";
import { enclaveCall } from "./auth";
import { masterSigner, type Master } from "./session";
import { getWallet } from "./wallet";

export type ExitGroup = "vault" | "venue" | "revoke";
export interface ExitStep { id: string; group: ExitGroup; label: string; status: "running" | "ok" | "failed" | "skipped"; detail?: string; canSelfSubmit?: boolean; txHash?: Hex }

export interface ExitDeps {
  vaultsOf(chainId: number, owner: Address): Promise<Address[]>;
  balance(token: Address, vault: Address): Promise<bigint>;
  nonce(chainId: number, owner: Address): Promise<bigint>;
  relay(kind: "withdraw" | "revoke", args: Record<string, unknown>, sig: Hex): Promise<RelayResult>;
  track(id: string): Promise<RelayResult>;
  selfSend(chainId: number, kind: "withdraw" | "revoke", args: Record<string, unknown>, sig: Hex): Promise<Hex>;
  /** Waits until the transaction is mined and says whether it succeeded. Throws when no receipt arrives in time. */
  receipt(chainId: number, hash: Hex): Promise<"success" | "reverted">;
  /** Best effort: ask the enclave to stop opening risk. Exit proceeds whatever this does. */
  reduceOnly(m: Master): Promise<void>;
  /** ER-1: one Hyperliquid dex of the account ("" = main, "xyz" = trade.xyz, "mkts" = Markets by Kinetiq). Throws when it cannot be read. */
  hlState(master: Address, dex: string): Promise<HlDexState>;
  /** Moves USDC from a HIP-3 dex to the main dex. Signed by the master; the destination is the master itself. */
  hlSendAsset(m: Master, sourceDex: string, amountUsd: string): Promise<void>;
  hlWithdraw(m: Master, destination: Address, amountUsd: string): Promise<void>;
  nowMs(): number;
}

export interface ExitOpts {
  selfSubmit?: boolean;
  destination: Address;
  /** The address string the user confirmed after it was shown back in full. Must equal `destination`. */
  confirmedDestination: string;
  chainId?: number;
  deps?: Partial<ExitDeps>;
  /** r2-r2_web_exit-02: the longest one relay call may take; tracking gets RELAY_TRACK_FACTOR times this. */
  relayTimeoutMs?: number;
  /** Aborting stops the run before its next step (the page does this when the user switches to "send it myself"). */
  signal?: AbortSignal;
  /** Key expiry dates to show for the revoke group, when known. */
  keyExpiries?: { venue: string; expiresAtMs: number }[];
}

export const LINKAGE_WARNING = "Sending it yourself pays gas from your connected wallet, which links that wallet to this account on chain.";
const TTL_S = 3600;
const RECEIPT_TIMEOUT_MS = 180_000;
/** Relayer answers about this one step (the relayer itself is working); anything else means skip it from now on. */
const STEP_CODES = new Set(["bad_sig", "expired", "nonce_used", "sim_revert", "bad_args", "resign_needed"]);
const RELAY_TIMEOUT_MS = 12_000, RELAY_TRACK_FACTOR = 8, VENUE_FETCH_MS = 15_000;
/** Resolves to `late()` once `ms` passes, whatever `p` does (it is left to settle on its own). */
function within<T>(p: Promise<T>, ms: number, late: () => T): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  p.catch(() => {});
  return Promise.race([p, new Promise<T>((r) => { t = setTimeout(() => r(late()), ms); })]).finally(() => clearTimeout(t));
}
/** A venue request (headers and body) cut off after VENUE_FETCH_MS. */
async function venueJson(url: string, init: RequestInit): Promise<{ ok: boolean; j: unknown }> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), VENUE_FETCH_MS);
  try {
    const r = await fetch(url, { ...init, signal: ac.signal });
    return { ok: r.ok, j: await r.json().catch(() => { if (ac.signal.aborted) throw new Error("venue unreachable"); return {}; }) };
  } catch { throw new Error("venue unreachable"); } finally { clearTimeout(t); }
}
const short = (a: string) => `${a.slice(0, 6)}...${a.slice(-4)}`;

const defaults: ExitDeps = {
  vaultsOf, balance: tokenBalance, nonce: ownerNonce, relay, track,
  async selfSend(chainId, kind, args, sig) {
    const w = getWallet();
    if (!w) throw new Error("connect a wallet to send it yourself");
    if ((await w.chainId()) !== chainId) await w.switchChain(chainId);
    return w.sendTransaction({ to: contractsFor(chainId).factory, data: callData(kind, args, sig) });
  },
  async receipt(_chainId, hash) {
    return (await publicClient().waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS, pollingInterval: 2000 })).status;
  },
  async reduceOnly(m) {
    // five seconds at most: a slow or dead enclave must never hold up the exit
    await Promise.race([
      enclaveCall(m, "POST", `/v1/masters/${m.address.toLowerCase()}/reduce-only`, { on: true }),
      new Promise((_r, rej) => setTimeout(() => rej(new Error("timeout")), 5000)),
    ]);
  },
  async hlState(master, dex) {
    const r = await venueJson(`${hlApi()}/info`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "clearinghouseState", user: master, ...(dex ? { dex } : {}) }), credentials: "omit" });
    if (!r.ok) throw new Error("venue unreachable");
    return parseHlState(r.j);
  },
  async hlSendAsset(m, sourceDex, amountUsd) {
    const time = Date.now();
    const { action, typedData } = sendAssetTypedData({ master: m.address, sourceDex, destinationDex: "", amountUsd, time, mainnet: hlMainnet() });
    const sig = await masterSigner(m).signTypedData(typedData as never);
    const r = sig.slice(2, 66), s = sig.slice(66, 130), v = parseInt(sig.slice(130, 132), 16);
    const res = await venueJson(`${hlApi()}/exchange`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, nonce: time, signature: { r: `0x${r}`, s: `0x${s}`, v } }), credentials: "omit" });
    const j = res.j as { status?: string };
    if (!res.ok || j.status !== "ok") throw new Error("the venue refused the move");
  },
  async hlWithdraw(m, destination, amountUsd) {
    const time = Date.now();
    const { action, typedData } = withdraw3TypedData({ destination, amountUsd, time, mainnet: hlMainnet() });
    const sig = await masterSigner(m).signTypedData(typedData as never);
    const r = (sig.slice(2, 66)), s = sig.slice(66, 130), v = parseInt(sig.slice(130, 132), 16);
    const res = await venueJson(`${hlApi()}/exchange`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, nonce: time, signature: { r: `0x${r}`, s: `0x${s}`, v } }), credentials: "omit" });
    const j = res.j as { status?: string };
    if (!res.ok || j.status === "err") throw new Error("the venue refused the withdrawal");
  },
  nowMs: () => Date.now(),
};

export async function* exitAll(ms: Master[], opts: ExitOpts): AsyncGenerator<ExitStep> {
  // R7: the destination is whatever the user typed and confirmed; nothing from a server fills it.
  if (!isAddress(opts.destination)) throw new Error("enter the address to send your funds to");
  if (opts.confirmedDestination.toLowerCase() !== opts.destination.toLowerCase()) throw new Error("the address you confirmed does not match the one you typed");
  const d: ExitDeps = { ...defaults, ...opts.deps };
  const wallet = getWallet();
  const chainId = opts.chainId ?? (wallet ? await wallet.chainId().catch(() => undefined) : undefined);

  let c: ReturnType<typeof contractsFor> | null = null;
  let tokens: { symbol: string; address: Address }[] = [];
  if (chainId !== undefined) { try { c = contractsFor(chainId); tokens = tokensFor(chainId); } catch (e) { if (!(e instanceof ChainMismatch)) throw e; } }
  if (!c || chainId === undefined) {
    // exit asks to switch chain; it does not fall back to any address from a server
    yield { id: "chain", group: "vault", label: "Switch your wallet to a supported network", status: "failed", detail: "Exit needs the network your accounts are on. Switch it in your wallet, then try again." };
    return;
  }
  const ch = chainId;

  let stalled = false;
  const relayMs = opts.relayTimeoutMs ?? RELAY_TIMEOUT_MS;
  const send = async (kind: "withdraw" | "revoke", args: Record<string, unknown>, sig: Hex): Promise<{ ok: boolean; detail?: string; canSelf?: boolean; tx?: Hex }> => {
    if (opts.selfSubmit) {
      // Broadcast is not done: wait for the receipt, and report a revert or a missing receipt as not done.
      let tx: Hex;
      try { tx = await d.selfSend(ch, kind, args, sig); } catch (e) { return { ok: false, detail: (e as Error).message, canSelf: true }; }
      let st: "success" | "reverted";
      try { st = await d.receipt(ch, tx); } catch { return { ok: false, tx, canSelf: true, detail: "Sent, but not confirmed yet. Check it in your wallet before you run the exit again." }; }
      return st === "success" ? { ok: true, tx } : { ok: false, tx, canSelf: true, detail: "The chain rejected this call. Nothing moved. Run the exit again to sign it fresh." };
    }
    // Any relayer refusal, failure or timeout offers "send it myself": the user's own wallet is always a way out, and
    // an exit the relayer accepted but never mined must not leave the user waiting on our service.
    // r2-r2_web_exit-02: every relayer call is bounded in time, and every relayer-wide failure
    // (unreachable, hung, 5xx, busy, region, unmined, or a "self-submit" hint) marks it stalled: later steps do not wait
    // on it again and go straight to "send it myself".
    if (opts.signal?.aborted) return { ok: false, detail: "Stopped.", canSelf: true };
    if (stalled) return { ok: false, detail: "The relayer did not send an earlier step. Send this one yourself.", canSelf: true };
    const r = await within(d.relay(kind, args, sig), relayMs, () => ({ ok: false, code: "timeout", message: "The relayer did not answer in time. Send it yourself.", selfSubmit: true }));
    if (!r.ok) { if (!STEP_CODES.has(r.code ?? "")) stalled = true; return { ok: false, detail: r.message, canSelf: true }; }
    if (r.state !== "mined" && r.selfSubmit) stalled = true; // this step is still tracked (bounded); later ones skip it
    const done = r.state === "mined" ? r : await within(d.track(r.id!), relayMs * RELAY_TRACK_FACTOR, () => ({ ok: false, code: "timeout", message: "The relayer did not answer in time. Send it yourself.", selfSubmit: true }));
    if (!done.ok && !STEP_CODES.has(done.code ?? "")) stalled = true;
    return done.ok ? { ok: true, tx: done.txHash } : { ok: false, detail: done.message, canSelf: true };
  };

  const found: { m: Master; vault: Address }[] = [];
  const lookupFailed: string[] = [];
  for (const m of ms) {
    try { for (const vault of await d.vaultsOf(ch, m.address)) found.push({ m, vault }); } catch { lookupFailed.push(m.address); }
  }
  for (const a of lookupFailed) yield { id: `lookup:${a}`, group: "vault", label: `Find the accounts of ${short(a)}`, status: "failed", detail: "The chain could not be read." };

  const deadline = () => BigInt(Math.floor(d.nowMs() / 1000) + TTL_S);
  // Per-owner nonce: the chain value, but never below the one after our own last confirmed action, so a lagging RPC
  // read after a mined step cannot hand out a used nonce.
  const nextNonce = new Map<string, bigint>();
  const nonceFor = async (owner: Address) => {
    const chain = await d.nonce(ch, owner), mine = nextNonce.get(owner.toLowerCase());
    return mine !== undefined && mine > chain ? mine : chain;
  };
  const used = (owner: Address, n: bigint) => nextNonce.set(owner.toLowerCase(), n + 1n);

  // (1) revokeBySig for every vault
  for (const { m, vault } of found) {
    const id = `revoke:${vault}`, label = `Stop the agent on vault ${short(vault)}`;
    yield { id, group: "vault", label, status: "running" };
    try {
      const nonce = await nonceFor(m.address), dl = deadline();
      const sig = await masterSigner(m).signTypedData(revokeTypedData(c.factory, ch, vault, nonce, dl) as never);
      const r = await send("revoke", { vault, deadline: dl }, sig);
      if (r.ok) used(m.address, nonce);
      yield { id, group: "vault", label, status: r.ok ? "ok" : "failed", detail: r.detail, canSelfSubmit: r.canSelf, txHash: r.tx };
    } catch (e) { yield { id, group: "vault", label, status: "failed", detail: (e as Error).message }; }
  }

  // (2) withdrawBySig of every token balance to the typed address
  for (const { m, vault } of found) {
    for (const t of tokens) {
      const id = `withdraw:${vault}:${t.address}`, label = `Withdraw ${t.symbol} from vault ${short(vault)}`;
      let amount: bigint;
      try { amount = await d.balance(t.address, vault); } catch { yield { id, group: "vault", label, status: "failed", detail: "The balance could not be read." }; continue; }
      if (amount === 0n) continue;
      yield { id, group: "vault", label, status: "running" };
      try {
        const nonce = await nonceFor(m.address), dl = deadline();
        const sig = await masterSigner(m).signTypedData(withdrawTypedData(c.factory, ch, vault, t.address, opts.destination, amount, nonce, dl) as never);
        const r = await send("withdraw", { vault, token: t.address, to: opts.destination, amount, deadline: dl }, sig);
        if (r.ok) used(m.address, nonce);
        yield { id, group: "vault", label, status: r.ok ? "ok" : "failed", detail: r.detail, canSelfSubmit: r.canSelf, txHash: r.tx };
      } catch (e) { yield { id, group: "vault", label, status: "failed", detail: (e as Error).message }; }
    }
  }

  // (3) venue close and withdrawals, signed by the master
  for (const m of ms) {
    const idc = `close:${m.address}`, lc = `Ask the agent to close positions only (account ${m.index + 1})`;
    try { await d.reduceOnly(m); yield { id: idc, group: "venue", label: lc, status: "ok" }; }
    catch { yield { id: idc, group: "venue", label: lc, status: "skipped", detail: "The agent service did not answer. Your withdrawal does not depend on it." }; }
    yield* hlSteps(d, m, opts.destination);
  }

  // (4) venue key revokes. No revoke call is recorded for either venue yet (docs/research/venues.md), so show the expiry.
  for (const k of opts.keyExpiries ?? []) {
    yield { id: `keyrevoke:${k.venue}`, group: "revoke", label: `${k.venue} agent key`, status: "skipped", detail: `Expires on ${new Date(k.expiresAtMs).toISOString().slice(0, 10)}. It cannot withdraw funds; remove it on the venue's own page if you want it gone sooner.` };
  }
}

/** ER-1: Hyperliquid keeps margin per dex and withdraw3 pays only from the main dex. Read every dex the product uses;
 *  margin held by open positions is a failed step (the user closes them); free USDC on xyz is moved to the main dex by
 *  a master-signed sendAsset to the master itself; then withdraw3. A dex that cannot be read is a failed step, never
 *  "nothing there". */
async function* hlSteps(d: ExitDeps, m: Master, destination: Address): AsyncGenerator<ExitStep> {
  const acct = `(account ${m.index + 1})`;
  const held = (st: HlDexState) => { const w = usdUnits(st.withdrawable)!, av = usdUnits(st.accountValue)!; return av > w ? av - w : 0n; };
  const usd = (u: bigint) => `${u / 1_000_000n}.${(u % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "") || "0"}`;
  const marginStep = (dex: string, name: string, h: bigint): ExitStep => ({ id: `margin:${dex || "main"}:${m.address}`, group: "venue", label: `Free the margin on ${name} ${acct}`, status: "failed",
    detail: `${usd(h)} USDC is held by open positions. Close them on Hyperliquid (the agent can no longer trade), then run the exit again.` });
  let moved = false;
  for (const dex of HL_EXIT_DEXES) {
    const name = `Hyperliquid ${dex} (${HL_DEX_NAME[dex]})`, id = `move:${dex}:${m.address}`, label = `Move USDC from ${name} to the main Hyperliquid account ${acct}`;
    let st: HlDexState;
    try { st = await d.hlState(m.address, dex); } catch { yield { id, group: "venue", label, status: "failed", detail: `${name} could not be read. Run the exit again.` }; continue; }
    const h = held(st);
    if (h > 0n) yield marginStep(dex, name, h);
    if (!(usdUnits(st.withdrawable)! > 0n)) continue;
    yield { id, group: "venue", label, status: "running" };
    try { await d.hlSendAsset(m, dex, st.withdrawable); moved = true; yield { id, group: "venue", label, status: "ok" }; }
    catch (e) { yield { id, group: "venue", label, status: "failed", detail: (e as Error).message }; }
  }
  const idh = `hl:${m.address}`, lh = `Withdraw from Hyperliquid ${acct}`;
  try {
    const st = await d.hlState(m.address, "");
    if (!moved) { const h = held(st); if (h > 0n) yield marginStep("", "the main Hyperliquid account", h); }
    if (!(usdUnits(st.withdrawable)! > 0n)) return;
    yield { id: idh, group: "venue", label: lh, status: "running" };
    await d.hlWithdraw(m, destination, st.withdrawable);
    yield { id: idh, group: "venue", label: lh, status: "ok" };
  } catch (e) { yield { id: idh, group: "venue", label: lh, status: "failed", detail: (e as Error).message }; }
}
