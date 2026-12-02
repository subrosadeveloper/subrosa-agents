// Live wiring: builds the AppState the 14a pages render from the chain, the enclave, the relayer and
// the statements service, and provides the actions. Every read is optional: when a service is down the page shows what
// it can, and the exit never waits on any of them.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Address } from "viem";
import type { AppState, Account, VenueKey } from "../types";
import { ActionsContext, type Actions } from "./actions";
import { approveHl, previewMandate, setMandate } from "./approvals";
import { ApiError, enclaveCall } from "./auth";
import { contractsFor, tokensFor } from "./contracts";
import { service, wcProjectId } from "./env";
import { exitAll } from "./exit";
import { vaultBalances, vaultsOf } from "./factory";
import { clear, currentMasters, derive, sessionVersion, subscribeSession, type Master } from "./session";
import { keysFromStatus, nextRunText, positionsFromStatus, serviceStateOf, SERVICE_COPY, statementRows, type CheckedStatement, type StatusKey } from "./live-map";
import { loadStatements, registerForStatements } from "./statements";
import { accountNote, addedAccounts, noteAccount, setAddedAccounts, shouldAskStatus } from "./seats";
import { ACCOUNT_SALT, bindHyperCore, isBound, openPolicy, openVault, predictedVault, setVenueAccount } from "./vault";
import { savePasskey, unlockPasskey } from "./passkey";
import { paidUntil, payPlan, planAccounts } from "./subscription";
import { brand } from "../sdk";
import { getWallet, injectedWallet, setWallet, subscribeWallet } from "./wallet";
import { useSyncExternalStore } from "react";

/** The vault limits used when none were saved for an account (the form's starting values). */
export const DEFAULT_LIMITS = { perOrderUsd: 500, dayUsd: 5000 };
const LOCKED = "Sign the message on the Connect page before this.";

const EMPTY: AppState = { loaded: false, nowMs: Date.now(), wallet: { connected: false }, relayer: "up", killSwitch: false, accounts: [], keys: [], statements: [], positions: [], mandate: null, nextRun: null, exitSteps: [] };

async function getJson<T>(url: string): Promise<T | null> {
  try { const r = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" }); return r.ok ? ((await r.json()) as T) : null; } catch { return null; }
}

/** The browser's own network flag; true where there is no navigator (tests, server). */
export function isOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

export function LiveProvider({ children, render }: { children?: ReactNode; render: (s: AppState) => ReactNode }) {
  useSyncExternalStore(subscribeSession, sessionVersion);
  useSyncExternalStore(subscribeWallet, () => getWallet());
  const [state, setState] = useState<AppState>(() => ({ ...EMPTY, online: isOnline() }));
  // offline: say so at once, and read everything again when the network is back
  useEffect(() => {
    const off = () => setState((s) => ({ ...s, online: false }));
    const on = () => { setState((s) => ({ ...s, online: true })); setTick((t) => t + 1); };
    window.addEventListener("offline", off);
    window.addEventListener("online", on);
    return () => { window.removeEventListener("offline", off); window.removeEventListener("online", on); };
  }, []);
  const [tick, setTick] = useState(0);
  const chainRef = useRef<number | null>(null);
  const bundles = useRef(new Map<number, true>());
  const checked = useRef<Record<number, CheckedStatement>>({});
  const [selected, setSelected] = useState(0);
  const selRef = useRef(0);
  const accountsRef = useRef<Account[]>([]);
  /** The vault of account i as the chain has it (opened), else its fixed address. */
  const vaultOfAccount = (i: number, chainId: number, m: Master): Address => (accountsRef.current.find((a) => a.index === i)?.vault as Address | undefined) ?? predictedVault(chainId, m.address);
  selRef.current = selected;
  /** The master the pages act on: the selected account, else account 1. */
  const pick = (i: number = selRef.current): Master => {
    const ms = currentMasters(), m = ms[i] ?? ms[0];
    if (!m) throw new Error(LOCKED);
    return m;
  };

  const refresh = useCallback(async () => {
    const wallet = getWallet(), masters = currentMasters();
    const chainId = wallet ? await wallet.chainId().catch(() => null) : null;
    chainRef.current = chainId;
    const next: AppState = { ...EMPTY, loaded: true, online: isOnline(), nowMs: Date.now(), wallet: wallet ? { connected: true, address: wallet.address } : { connected: false } };
    // services: each one optional, none can fail the page
    let relayerUrl = "", statementsUrl = "";
    try { relayerUrl = service("relayer"); } catch { /* unset */ }
    try { statementsUrl = service("statements"); } catch { /* unset */ }
    const [health, latest] = await Promise.all([
      relayerUrl ? getJson<{ ok: boolean }>(`${relayerUrl}/v1/health`) : null,
      statementsUrl ? getJson<{ epoch: number }>(`${statementsUrl}/v1/epochs/latest`) : null,
    ]);
    // an unset relayer URL is not a running relayer: Status says "Not configured" and the exit sends things itself
    next.relayer = relayerUrl && health ? "up" : "down";
    if (!relayerUrl) next.relayerUnset = true;
    if (latest?.epoch) {
      next.statements = statementRows(latest.epoch, checked.current);
    }
    if (masters.length && chainId !== null) {
      try { next.planAccounts = await planAccounts(chainId); } catch { /* no router or no answer: treated as 1 account */ }
      // Accounts shown: the ones the user added on this device (up to the plan's count), plus any that has a vault.
      // An account with a vault is never hidden, whatever the plan says.
      const shown = Math.min(masters.length, Math.max(1, Math.min(addedAccounts(), next.planAccounts || 1)));
      try {
        contractsFor(chainId);
        const toks = tokensFor(chainId);
        const accounts: Account[] = [];
        for (const m of masters) {
          const vs = await vaultsOf(chainId, m.address);
          // todo 29 gap 2: an added account with no vault yet shows the address to fund (fixed before the vault exists)
          if (!vs.length && m.index >= shown) continue;
          const vault = vs[0] ?? predictedVault(chainId, m.address);
          const balances = await vaultBalances(vault, toks);
          const bound = vs.length ? await isBound(vault, m.address).catch(() => undefined) : undefined;
          accounts.push({ index: m.index, label: `Account ${m.index + 1}`, master: m.address, vault, opened: vs.length > 0, balances: balances.filter((b) => b.amount !== "0" && b.amount !== "0.0"), ...(bound === undefined ? {} : { bound }) });
        }
        next.accounts = accounts;
        accountsRef.current = accounts;
      } catch { next.chainUnread = true; /* chain unreadable: accounts stay empty (the shell says why), Exit still works */ }
      const sel = next.accounts.some((a) => a.index === selRef.current) ? selRef.current : (next.accounts[0]?.index ?? 0);
      next.selected = sel;
      const note = masters[sel] ? accountNote(masters[sel]) : {};
      if (note.perOrderUsd && note.dayUsd) next.limits = { perOrderUsd: note.perOrderUsd, dayUsd: note.dayUsd };
      // enclave status per account: keys for every account; the brake, mandate, positions and next run of the selected one
      const keys: VenueKey[] = [];
      for (const a of next.accounts) {
        const m = masters[a.index];
        if (!shouldAskStatus(m)) continue; // the enclave already said this account has no seat (seats.ts)
        try {
          const s = await enclaveCall<{ killed: boolean; mandateHash: string | null; nextRunAt: number | null; positions?: Record<string, number>; keys?: StatusKey[] }>(m, "GET", `/v1/masters/${m.address.toLowerCase()}/status`);
          keys.push(...keysFromStatus(a.index, s.keys));
          if (a.index !== sel) continue;
          next.service = "seat";
          next.killSwitch = s.killed;
          next.positions = positionsFromStatus(s.positions);
          if (s.mandateHash) {
            // the enclave keeps only the hash: the template is named when it matches the one this browser saved
            const t = note.mandateHash === s.mandateHash ? brand.templates.find((x) => x.id === note.template) : undefined;
            next.mandate = { template: t ? t.title : "Saved", summary: t ? t.mandate : "A mandate is set.", ...(next.limits ?? {}) };
            next.nextRun = nextRunText(s.nextRunAt);
          }
        } catch (e) {
          // no seat is an answer (401), not an outage
          if (a.index === sel) next.service = e instanceof ApiError ? serviceStateOf(e.status, e.code) : "down";
        }
      }
      next.keys = keys;
      next.exitSteps = [
        ...next.accounts.filter((a) => a.opened !== false).map((a) => ({ id: `v${a.index}`, group: "vault" as const, label: `Withdraw from the vault on ${a.label}` })),
        ...keys.filter((k) => k.status !== "pending").map((k) => ({ id: `k${k.id}`, group: "revoke" as const, label: `Revoke the ${k.venue} agent key` })),
      ];
    }
    setState(next);
  }, []);

  useEffect(() => { void refresh(); }, [refresh, tick, sessionVersion()]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);
  useEffect(() => subscribeWallet(() => setTick((n) => n + 1)), []);

  const actions = useMemo<Actions>(() => ({
    async connect(provider) { setWallet(await injectedWallet(provider)); },
    async connectWalletConnect() {
      const { walletConnectWallet } = await import("./walletconnect");
      setWallet(await walletConnectWallet(wcProjectId()));
    },
    async derive() { await derive(); },
    lock() { clear(); },
    savePasskey: () => savePasskey(),
    unlockPasskey: () => unlockPasskey(),
    async payPlan(planId, periods) { await payPlan(planId, periods); setTick((n) => n + 1); },
    async paidUntil() {
      const w = getWallet();
      if (!w) throw new Error("connect a wallet before this");
      return paidUntil(await w.chainId());
    },
    async approve(venue, i) {
      const m = currentMasters()[i];
      if (!m) throw new Error(LOCKED);
      try { if (venue !== "hl") throw new Error("Only Hyperliquid keys can be approved."); await approveHl(m); }
      catch (e) {
        // a refusal for capacity is a state of the service, said in plain words on the page
        const st = e instanceof ApiError ? serviceStateOf(e.status, e.code) : null;
        if (st === "full" || st === "busy") { setState((s) => ({ ...s, service: st })); throw new Error(SERVICE_COPY[st]); }
        if (e instanceof ApiError && e.code === "venue_rejected") throw new Error("The venue did not accept the approval, so no key is active. Check that this account is funded at the venue, then try again.");
        throw e;
      }
      setTick((n) => n + 1);
    },
    async saveLimits(perOrderUsd, dayUsd) {
      noteAccount(pick(), { perOrderUsd, dayUsd });
      setState((s) => ({ ...s, limits: { perOrderUsd, dayUsd }, mandate: s.mandate ? { ...s.mandate, perOrderUsd, dayUsd } : s.mandate }));
    },
    async brake(on) {
      // the user's own reduce-only brake (enclave route "reduce-only"); closing and reducing stay open either way
      const m = pick();
      await enclaveCall(m, "POST", `/v1/masters/${m.address.toLowerCase()}/reduce-only`, { on });
      setTick((n) => n + 1);
    },
    selectAccount(i) {
      if (!currentMasters()[i]) return;
      if (i !== selRef.current) checked.current = {}; // statements are per account
      selRef.current = i;
      setSelected(i);
      setTick((n) => n + 1);
    },
    addAccount() {
      setAddedAccounts(Math.min(currentMasters().length, addedAccounts() + 1));
      setTick((n) => n + 1);
    },
    async openVault(i, selfSubmit) {
      const m = currentMasters()[i];
      if (!m) throw new Error(LOCKED);
      const chainId = chainRef.current ?? (await getWallet()?.chainId());
      if (chainId === undefined) throw new Error("Connect a wallet before this.");
      const n = accountNote(m);
      await openVault(m, ACCOUNT_SALT, openPolicy(n.perOrderUsd && n.dayUsd ? { perOrderUsd: n.perOrderUsd, dayUsd: n.dayUsd } : DEFAULT_LIMITS), { chainId, selfSubmit });
      setTick((n) => n + 1);
    },
    async bindHyperCore(i, selfSubmit) {
      const m = currentMasters()[i];
      if (!m) throw new Error(LOCKED);
      const chainId = chainRef.current ?? (await getWallet()?.chainId());
      if (chainId === undefined) throw new Error("Connect a wallet before this.");
      await bindHyperCore(m, vaultOfAccount(i, chainId, m), { chainId, selfSubmit });
      setTick((n) => n + 1);
    },
    async setVenueAccount(i, selfSubmit) {
      const m = currentMasters()[i];
      if (!m) throw new Error(LOCKED);
      const chainId = chainRef.current ?? (await getWallet()?.chainId());
      if (chainId === undefined) throw new Error("Connect a wallet before this.");
      await setVenueAccount(m, vaultOfAccount(i, chainId, m), { chainId, selfSubmit });
      setTick((n) => n + 1);
    },
    async previewMandate(text) {
      return previewMandate(pick(), text);
    },
    async saveMandate(template, params) {
      const m = pick();
      const mandateHash = await setMandate(m, template, params);
      noteAccount(m, { mandateHash, template });
      setTick((n) => n + 1);
    },
    async telegramCode(i) {
      const m = currentMasters()[i];
      if (!m) throw new Error(LOCKED);
      return (await enclaveCall<{ code: string }>(m, "POST", `/v1/masters/${m.address.toLowerCase()}/tg-link`, {})).code;
    },
    async runExit(o, onStep) {
      const keyExpiries = state.keys.filter((k) => k.expiresAtMs && k.status !== "pending").map((k) => ({ venue: k.venue, expiresAtMs: k.expiresAtMs! }));
      // r2-r2_web_exit-02: an aborted run (the user chose "send it myself") stops at once, even mid-step.
      const it = exitAll([...currentMasters()], { destination: o.destination as Address, confirmedDestination: o.confirmed, selfSubmit: o.selfSubmit, keyExpiries, signal: o.signal });
      const stop = new Promise<"stop">((r) => { if (o.signal?.aborted) r("stop"); o.signal?.addEventListener("abort", () => r("stop"), { once: true }); });
      for (;;) {
        const n = await Promise.race([it.next(), stop]);
        if (n === "stop" || n.done) break;
        onStep(n.value);
      }
      setTick((n) => n + 1);
    },
    async decrypt(epoch) {
      const m = pick();
      const chainId = chainRef.current ?? (await getWallet()?.chainId());
      if (chainId === undefined) throw new Error("Connect a wallet before this.");
      bundles.current.set(epoch, true);
      const r = await loadStatements(m, epoch, { chainId });
      checked.current[epoch] = { day: r.day, proofOk: r.proofOk };
      setState((s) => ({ ...s, statements: s.statements.map((x) => (x.epoch === epoch ? { ...x, period: r.day, proof: r.proofOk ? "verified" : "failed" } : x)) }));
      return r;
    },
    async decryptWeekly(week) {
      const m = pick();
      const chainId = chainRef.current ?? (await getWallet()?.chainId());
      if (chainId === undefined) throw new Error("Connect a wallet before this.");
      return loadStatements(m, week, { chainId, book: "weekly" });
    },
    async optInStatements() {
      await registerForStatements(pick());
    },
  }), [state.keys]);

  return <ActionsContext.Provider value={actions}>{render(state)}{children}</ActionsContext.Provider>;
}
