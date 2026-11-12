// One-click exit (R5, R6, R7). Order: (1) revokeBySig for every vault, (2) withdrawBySig of every token balance to the
// address the user typed, (3) venue close and withdrawals signed by the master, (4) venue key revokes. Each step is
// independent: a failure is reported and the next step still runs. Nothing here reads the region API, the enclave's
// state, the statements API or the kill switch to decide anything; the exit needs the chain, the master keys, and
// either the relayer or the user's own wallet.
import { isAddress, type Address, type Hex } from "viem";
import { revokeTypedData, withdrawTypedData } from "../../../sdk/src/vault";
import { withdraw3TypedData } from "../../../sdk/src/venues/hyperliquid";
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
  hlWithdrawable(master: Address): Promise<string>;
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
  /** Key expiry dates to show for the revoke group, when known. */
  keyExpiries?: { venue: string; expiresAtMs: number }[];
}

export const LINKAGE_WARNING = "Sending it yourself pays gas from your connected wallet, which links that wallet to this account on chain.";
const TTL_S = 3600;
const RECEIPT_TIMEOUT_MS = 180_000;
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
  async hlWithdrawable(master) {
    const r = await fetch(`${hlApi()}/info`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "clearinghouseState", user: master }), credentials: "omit" });
    if (!r.ok) throw new Error("venue unreachable");
    return String(((await r.json()) as { withdrawable?: string }).withdrawable ?? "0");
  },
  async hlWithdraw(m, destination, amountUsd) {
    const time = Date.now();
    const { action, typedData } = withdraw3TypedData({ destination, amountUsd, time, mainnet: hlMainnet() });
    const sig = await masterSigner(m).signTypedData(typedData as never);
    const r = (sig.slice(2, 66)), s = sig.slice(66, 130), v = parseInt(sig.slice(130, 132), 16);
    const res = await fetch(`${hlApi()}/exchange`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, nonce: time, signature: { r: `0x${r}`, s: `0x${s}`, v } }), credentials: "omit" });
    const j = (await res.json().catch(() => ({}))) as { status?: string };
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
    // After one accepted-but-unmined timeout the relayer is stalled: later steps do not wait on it again.
    if (stalled) return { ok: false, detail: "The relayer has not sent your earlier step yet. Send this one yourself.", canSelf: true };
    const r = await d.relay(kind, args, sig);
    if (!r.ok) return { ok: false, detail: r.message, canSelf: true };
    const done = r.state === "mined" ? r : await d.track(r.id!);
    if (!done.ok && done.code === "timeout") stalled = true;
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
    const idh = `hl:${m.address}`, lh = `Withdraw from Hyperliquid (trade.xyz) (account ${m.index + 1})`;
    try {
      const amt = await d.hlWithdrawable(m.address);
      if (!(Number(amt) > 0)) continue;
      yield { id: idh, group: "venue", label: lh, status: "running" };
      await d.hlWithdraw(m, opts.destination, amt);
      yield { id: idh, group: "venue", label: lh, status: "ok" };
    } catch (e) { yield { id: idh, group: "venue", label: lh, status: "failed", detail: (e as Error).message }; }
  }

  // (4) venue key revokes. No revoke call is recorded for either venue yet (docs/research/venues.md), so show the expiry.
  for (const k of opts.keyExpiries ?? []) {
    yield { id: `keyrevoke:${k.venue}`, group: "revoke", label: `${k.venue} agent key`, status: "skipped", detail: `Expires on ${new Date(k.expiresAtMs).toISOString().slice(0, 10)}. It cannot withdraw funds; remove it on the venue's own page if you want it gone sooner.` };
  }
}
