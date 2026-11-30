// One-click exit (R5, R6, R7). Order: (1) revokeBySig for every vault, (2) withdrawBySig of every token balance to the
// address the user typed, (3) venue close and withdrawals signed by the master, (4) the Hyperliquid agent key removal (spec B§3). Each step is
// independent: a failure is reported and the next step still runs. Nothing here reads the enclave's
// state, the statements API or the kill switch to decide anything; the exit needs the chain, the master keys, and
// either the relayer or the user's own wallet. One best-effort call is left out when it could only be refused: the
// vault revoke when the chain shows no agent and no HyperCore account on the vault (nothing to stop). A read that
// fails sends the call as before. The reduce-only ask is always sent (DR-2); a "no seat" this browser remembers
// (seats.ts) only words its refusal. Neither touches a withdrawal.
import { isAddress, type Address, type Hex } from "viem";
import { revokeTypedData, withdrawTypedData } from "../../../sdk/src/vault";
import { approveAgent, withdraw3TypedData } from "../../../sdk/src/venues/hyperliquid";
import { HL_DEX_NAME, HL_EXIT_DEXES, HL_SPOT_USDC_TOKEN, exitDexes, parseExtraAgents, parseHlState, parsePerpDexs, parseSpot, sendAssetTypedData, throwawayAddress, usdClassTransferTypedData, usdUnits, type HlAgent, type HlDexState, type SpotBalance } from "./exit-hl";
import { ChainMismatch, contractsFor, tokensFor } from "./contracts";
import { callData, ownerNonce, publicClient, tokenBalance, vaultAgent, vaultsOf } from "./factory";
import { seatState, type SeatState } from "./seats";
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
  /** What the enclave last told this browser about the master's seat; words a refused reduce-only, never skips it. */
  seat(m: Master): SeatState;
  /** The vault's agent and HyperCore account on chain. Throws when they cannot be read (the revoke is then sent). */
  vaultAgent(chainId: number, vault: Address): Promise<{ agent: Address; hlAccount: Address }>;
  /** ER-1: one Hyperliquid dex of the account ("" = main, "xyz" = trade.xyz, "mkts" = Markets by Kinetiq). Throws when it cannot be read. */
  hlState(master: Address, dex: string): Promise<HlDexState>;
  /** Moves USDC from a HIP-3 dex to the main dex. Signed by the master; the destination is the master itself. */
  hlSendAsset(m: Master, sourceDex: string, amountUsd: string): Promise<void>;
  hlWithdraw(m: Master, destination: Address, amountUsd: string): Promise<void>;
  /** P-I-01: every HIP-3 dex name perpDexs lists. Throws when it cannot be read. */
  hlDexes(): Promise<string[]>;
  /** P-I-01: the collateral token id of a dex (0 = USDC). Throws when it cannot be read. */
  hlCollateral(dex: string): Promise<number>;
  /** P-I-01: the account's HyperCore spot balances. Throws when they cannot be read. */
  hlSpot(master: Address): Promise<SpotBalance[]>;
  /** P-I-01: usdClassTransfer of spot USDC to perp, signed by the master (same account, toPerp only). */
  hlToPerp(m: Master, amountUsd: string): Promise<void>;
  /** Spec B§3: the named Hyperliquid agents approved on the master. Throws when they cannot be read. */
  hlAgents(master: Address): Promise<HlAgent[]>;
  /** Spec B§3: deregisters the named agent: a master-signed approveAgent of a throwaway address under the same name. */
  hlRevokeAgent(m: Master, name: string): Promise<void>;
  /** P-I-02: the native HYPE balance of a vault, in wei. Throws when it cannot be read. */
  vaultHype(chainId: number, vault: Address): Promise<bigint>;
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
/** Every code the relayer (or this client, for a timeout or a lost connection) can answer, and what the exit does:
 *  - "step": about this signature only (sign again or send it yourself); the relayer itself is working.
 *  - "own_step" (DR-1, DR2-L4): a refusal for this one vault's step (dust, nothing to move, a token or vault the
 *    relayer does not pay for, a step over its gas cap, a call the chain reverted). It never marks the relayer
 *    stalled, so one vault's refusal cannot send every later vault's withdrawal to self-submit.
 *  - "relayer": the relayer is down, busy or out of gas; later steps skip it and go straight to "send it myself".
 *  Unknown codes count as "relayer" (fail safe: never wait on a relayer we do not understand). The refusal-code
 *  contract test (web/test/wiring/exit.refusal-codes.test.ts) fails when the relayer gains a code missing here. */
export const RELAYER_CODE_CLASS: Readonly<Record<string, "step" | "own_step" | "relayer">> = {
  bad_sig: "step", expired: "step", nonce_used: "step", sim_revert: "step", bad_args: "step", resign_needed: "step",
  dust: "own_step", no_value: "own_step", not_relayed: "own_step", too_costly: "own_step", reverted: "own_step",
  region: "own_step", // the region gate refuses opens only (never an exit route); classed here so it can never stall an exit
  busy: "relayer", rpc_down: "relayer", runway_empty: "relayer", rpc_error: "relayer", send_error: "relayer",
  not_found: "relayer", timeout: "relayer", unreachable: "relayer", error: "relayer",
};
const stepOnly = (code: string | undefined) => {
  const c = code ? RELAYER_CODE_CLASS[code] : undefined;
  return c === "step" || c === "own_step";
};
const RELAY_TIMEOUT_MS = 12_000, RELAY_TRACK_FACTOR = 8, VENUE_FETCH_MS = 15_000, VAULT_READ_MS = 5_000;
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
const ZERO = "0x0000000000000000000000000000000000000000";
/** Hyperliquid nonces must differ per signer: two removals in the same millisecond take the next one. */
let lastHlNonce = 0;
const hlNonce = () => (lastHlNonce = Math.max(Date.now(), lastHlNonce + 1));
const short = (a: string) => `${a.slice(0, 6)}...${a.slice(-4)}`;
/** wei -> "5" / "0.25" HYPE (18 decimals, trailing zeros dropped). */
const hype = (w: bigint) => { const f = (w % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, ""); return `${w / 10n ** 18n}${f ? `.${f}` : ""}`; };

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
  seat: (m) => seatState(m),
  async vaultAgent(_chainId, vault) { return vaultAgent(vault); },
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
  async hlDexes() {
    const r = await venueJson(`${hlApi()}/info`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "perpDexs" }), credentials: "omit" });
    if (!r.ok) throw new Error("venue unreachable");
    return parsePerpDexs(r.j);
  },
  async hlCollateral(dex) {
    const r = await venueJson(`${hlApi()}/info`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "meta", dex }), credentials: "omit" });
    const c = (r.j as { collateralToken?: unknown } | null)?.collateralToken;
    if (!r.ok || typeof c !== "number" || !Number.isInteger(c) || c < 0) throw new Error("venue unreachable");
    return c;
  },
  async hlSpot(master) {
    const r = await venueJson(`${hlApi()}/info`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "spotClearinghouseState", user: master }), credentials: "omit" });
    if (!r.ok) throw new Error("venue unreachable");
    return parseSpot(r.j);
  },
  async hlToPerp(m, amountUsd) {
    const time = Date.now();
    const { action, typedData } = usdClassTransferTypedData({ amountUsd, time, mainnet: hlMainnet() });
    const sig = await masterSigner(m).signTypedData(typedData as never);
    const r = sig.slice(2, 66), s = sig.slice(66, 130), v = parseInt(sig.slice(130, 132), 16);
    const res = await venueJson(`${hlApi()}/exchange`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, nonce: time, signature: { r: `0x${r}`, s: `0x${s}`, v } }), credentials: "omit" });
    const j = res.j as { status?: string };
    if (!res.ok || j.status !== "ok") throw new Error("the venue refused the move");
  },
  async hlAgents(master) {
    const r = await venueJson(`${hlApi()}/info`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "extraAgents", user: master }), credentials: "omit" });
    if (!r.ok) throw new Error("venue unreachable");
    return parseExtraAgents(r.j);
  },
  async hlRevokeAgent(m, name) {
    const time = hlNonce();
    // a short expiry on the throwaway: it has no key, and the approval lapses a day later in any case
    const { action, typedData } = approveAgent({ agentAddress: throwawayAddress(), agentName: name, validUntilMs: time + 86_400_000, nonce: time, mainnet: hlMainnet() }, time);
    const sig = await masterSigner(m).signTypedData(typedData as never);
    const r = sig.slice(2, 66), s = sig.slice(66, 130), v = parseInt(sig.slice(130, 132), 16);
    const res = await venueJson(`${hlApi()}/exchange`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, nonce: time, signature: { r: `0x${r}`, s: `0x${s}`, v } }), credentials: "omit" });
    const j = res.j as { status?: string };
    if (!res.ok || j.status !== "ok") throw new Error("Hyperliquid refused the removal");
  },
  async vaultHype(_chainId, vault) { return publicClient().getBalance({ address: vault }); },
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
    // (unreachable, hung, 5xx, busy, unmined, or a "self-submit" hint) marks it stalled: later steps do not wait
    // on it again and go straight to "send it myself".
    if (opts.signal?.aborted) return { ok: false, detail: "Stopped.", canSelf: true };
    if (stalled) return { ok: false, detail: "The relayer did not send an earlier step. Send this one yourself.", canSelf: true };
    const r = await within(d.relay(kind, args, sig), relayMs, () => ({ ok: false, code: "timeout", message: "The relayer did not answer in time. Send it yourself.", selfSubmit: true }));
    if (!r.ok) { if (!stepOnly(r.code)) stalled = true; return { ok: false, detail: r.message, canSelf: true }; }
    if (r.state !== "mined" && r.selfSubmit) stalled = true; // this step is still tracked (bounded); later ones skip it
    const done = r.state === "mined" ? r : await within(d.track(r.id!), relayMs * RELAY_TRACK_FACTOR, () => ({ ok: false, code: "timeout", message: "The relayer did not answer in time. Send it yourself.", selfSubmit: true }));
    if (!done.ok && !stepOnly(done.code)) stalled = true;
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
    // The chain says there is nothing to stop only when the vault has no agent AND no HyperCore account (revoke clears
    // both). The read is bounded at VAULT_READ_MS: unreadable or slow means send the revoke anyway, so a read that never
    // answers cannot hold the exit up. Revoke moves no funds; every withdrawal below runs either way.
    let empty = false;
    try {
      const v = await within(d.vaultAgent(ch, vault), VAULT_READ_MS, () => null);
      empty = !!v && v.agent.toLowerCase() === ZERO && v.hlAccount.toLowerCase() === ZERO;
    } catch { /* send it */ }
    if (empty) { yield { id, group: "vault", label, status: "skipped", detail: "This vault has no agent key. Nothing to stop." }; continue; }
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

  // (2b) P-I-02: HYPE at a vault (sent to its address before it opened, or forced in) leaves only by withdrawEth, an
  // owner call from the account key itself (the relayer has no signed form of it). Shown, never "nothing there".
  for (const { m, vault } of found) {
    const id = `hype:${vault}`, label = `HYPE in vault ${short(vault)}`;
    let wei: bigint;
    try { wei = await d.vaultHype(ch, vault); } catch { yield { id, group: "vault", label, status: "failed", detail: "The HYPE balance could not be read. Run the exit again." }; continue; }
    if (wei === 0n) continue;
    yield { id, group: "vault", label, status: "failed", detail: `${hype(wei)} HYPE is in this vault. It comes out with withdrawEth sent from account ${m.index + 1} itself (it needs a little HYPE for gas): run app/scripts/exit/exit.sh with --execute, or see the exit guide.` };
  }

  // (3) venue close and withdrawals, signed by the master
  for (const m of ms) {
    const idc = `close:${m.address}`, lc = `Ask the agent to close positions only (account ${m.index + 1})`;
    // DR-2: always asked (bounded to 5 s). A cached "no seat" can be up to a day old and a seat made in another
    // browser since then would never be told to stop; the cache only words the answer when the ask is refused.
    try { await d.reduceOnly(m); yield { id: idc, group: "venue", label: lc, status: "ok" }; }
    catch {
      let noSeat = false;
      try { noSeat = d.seat(m) === "none"; } catch { /* unknown */ }
      yield { id: idc, group: "venue", label: lc, status: "skipped", detail: noSeat ? "This account has no agent seat, so there is nothing to stop." : "The agent service did not answer. Your withdrawal does not depend on it." };
    }
    yield* hlSteps(d, m, opts.destination);
  }

  // (4) Spec B§3: the vault revoke "also triggers an off-chain revoke of the HyperCore approveAgent approval". Run
  // after every withdrawal, so it never holds one up; a failure here is reported and nothing else depends on it.
  const hlExpiry = (opts.keyExpiries ?? []).find((k) => /hyperliquid/i.test(k.venue))?.expiresAtMs;
  const day = (ms: number | null | undefined) => (ms ? ` on ${new Date(ms).toISOString().slice(0, 10)}` : "");
  const after = "Your withdrawal did not wait for this. Run the exit again to try once more.";
  for (const m of ms) {
    if (opts.signal?.aborted) return;
    const acct = `(account ${m.index + 1})`, label = `Remove the Hyperliquid agent key ${acct}`;
    let agents: HlAgent[];
    try { agents = await d.hlAgents(m.address); } catch {
      yield { id: `agentrevoke:${m.address}`, group: "revoke", label, status: "failed", detail: `Hyperliquid could not be read, so the agent key was not removed. It cannot withdraw funds, and it expires by itself${day(hlExpiry)}. ${after}` };
      continue;
    }
    if (!agents.length) { yield { id: `agentrevoke:${m.address}`, group: "revoke", label, status: "skipped", detail: "No Hyperliquid agent key is approved on this account." }; continue; }
    for (const a of agents) {
      const id = `agentrevoke:${a.name}:${m.address}`;
      yield { id, group: "revoke", label, status: "running" };
      try { await d.hlRevokeAgent(m, a.name); yield { id, group: "revoke", label, status: "ok", detail: `Hyperliquid no longer accepts orders from key ${short(a.address)}.` }; }
      catch { yield { id, group: "revoke", label, status: "failed", detail: `Hyperliquid did not take the removal. Key ${short(a.address)} cannot withdraw funds, and it expires by itself${day(a.validUntil ?? hlExpiry)}. ${after}` }; }
    }
  }
}

/** ER-1: Hyperliquid keeps margin per dex and withdraw3 pays only from the main dex. P-I-01: HyperCore spot (where a
 *  HyperEVM deposit lands) and every dex perpDexs lists are read too. Free spot USDC moves to perp by a master-signed
 *  usdClassTransfer; free USDC on a dex moves to the main dex by a master-signed sendAsset to the master itself; then
 *  withdraw3. Margin held by open positions, other spot coins and a dex whose collateral is not USDC are failed steps
 *  with the action to take. Anything that cannot be read is a failed step, never "nothing there". */
async function* hlSteps(d: ExitDeps, m: Master, destination: Address): AsyncGenerator<ExitStep> {
  const acct = `(account ${m.index + 1})`;
  const held = (st: HlDexState) => { const w = usdUnits(st.withdrawable)!, av = usdUnits(st.accountValue)!; return av > w ? av - w : 0n; };
  const usd = (u: bigint) => `${u / 1_000_000n}.${(u % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "") || "0"}`;
  const marginStep = (dex: string, name: string, h: bigint): ExitStep => ({ id: `margin:${dex || "main"}:${m.address}`, group: "venue", label: `Free the margin on ${name} ${acct}`, status: "failed",
    detail: `${usd(h)} USDC is held by open positions. Close them on Hyperliquid (the agent can no longer trade), then run the exit again.` });
  let moved = false;

  // spot
  const ids = `spot:${m.address}`, ls = `Move USDC from Hyperliquid spot to the main Hyperliquid account ${acct}`;
  let spot: SpotBalance[] | null = null;
  try { spot = await d.hlSpot(m.address); } catch { yield { id: ids, group: "venue", label: ls, status: "failed", detail: "Hyperliquid spot could not be read. Run the exit again." }; }
  for (const b of spot ?? []) {
    const total = usdUnits(b.total)!, hold = usdUnits(b.hold)!;
    if (b.token !== HL_SPOT_USDC_TOKEN) {
      if (total > 0n || /[1-9]/.test(b.total)) yield { id: `spotcoin:${b.token}:${m.address}`, group: "venue", label: `${b.coin} on Hyperliquid spot ${acct}`, status: "failed",
        detail: `${b.total} ${b.coin} is on Hyperliquid spot. Sell it for USDC or send it out on Hyperliquid with this account, then run the exit again.` };
      continue;
    }
    if (hold > 0n) yield { id: `spothold:${m.address}`, group: "venue", label: `Free the USDC in Hyperliquid spot orders ${acct}`, status: "failed",
      detail: `${usd(hold)} USDC is held by open spot orders. Cancel them on Hyperliquid, then run the exit again.` };
    const free = total > hold ? total - hold : 0n;
    if (free === 0n) continue;
    yield { id: ids, group: "venue", label: ls, status: "running" };
    try { await d.hlToPerp(m, usd(free)); moved = true; yield { id: ids, group: "venue", label: ls, status: "ok" }; }
    catch (e) { yield { id: ids, group: "venue", label: ls, status: "failed", detail: (e as Error).message }; }
  }

  // every dex
  let listed: string[] | null = null;
  try { listed = await d.hlDexes(); } catch {
    yield { id: `dexes:${m.address}`, group: "venue", label: `Read the list of Hyperliquid dexes ${acct}`, status: "failed",
      detail: `The list could not be read, so only ${HL_EXIT_DEXES.join(" and ")} were checked. Run the exit again.` };
  }
  for (const dex of exitDexes(listed)) {
    const name = `Hyperliquid ${dex}${dex in HL_DEX_NAME ? ` (${HL_DEX_NAME[dex as keyof typeof HL_DEX_NAME]})` : ""}`, id = `move:${dex}:${m.address}`, label = `Move USDC from ${name} to the main Hyperliquid account ${acct}`;
    let st: HlDexState;
    try { st = await d.hlState(m.address, dex); } catch { yield { id, group: "venue", label, status: "failed", detail: `${name} could not be read. Run the exit again.` }; continue; }
    const w = usdUnits(st.withdrawable)!, av = usdUnits(st.accountValue)!;
    if (w === 0n && av === 0n) continue;
    if (!(HL_EXIT_DEXES as readonly string[]).includes(dex)) {
      let col: number;
      try { col = await d.hlCollateral(dex); } catch { yield { id, group: "venue", label, status: "failed", detail: `The collateral of ${name} could not be read. Run the exit again.` }; continue; }
      if (col !== HL_SPOT_USDC_TOKEN) {
        yield { id, group: "venue", label: `Funds on ${name} ${acct}`, status: "failed",
          detail: `${st.accountValue} of collateral token ${col} (not USDC) is on ${name}. Close any positions and move it out on Hyperliquid with this account, then run the exit again.` };
        continue;
      }
    }
    const h = held(st);
    if (h > 0n) yield marginStep(dex, name, h);
    if (!(w > 0n)) continue;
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
