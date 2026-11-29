// Live wiring (ported from backend/web for the dashboard): builds the AppState the dashboard renders from the chain, the enclave, the relayer and
// the statements service, and provides the actions. Every read is optional: when a service is down the page shows what
// it can, and the exit never waits on any of them.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Address } from "viem";
import type { AppState, Account, VenueKey } from "../types";
import { ActionsContext, type Actions } from "./actions";
import { approveHl, setMandate } from "./approvals";
import { ApiError, enclaveCall } from "./auth";
import { contractsFor, tokensFor } from "./contracts";
import { service, wcProjectId } from "./env";
import { exitAll } from "./exit";
import { vaultBalances, vaultsOf } from "./factory";
import { clear, currentMasters, derive, sessionVersion, subscribeSession } from "./session";
import { keysFromStatus, serviceStateOf, SERVICE_COPY, statementRows, type CheckedStatement, type StatusKey } from "./live-map";
import { loadStatements } from "./statements";
import { savePasskey, unlockPasskey } from "./passkey";
import { paidUntil, payPlan } from "./subscription";
import { shouldAskStatus } from "./seats";
import { ACCOUNT_SALT, openPolicy, openVault, predictedVault } from "./vault";
import { getWallet, injectedWallet, setWallet, subscribeWallet } from "./wallet";
import { useSyncExternalStore } from "react";

const EMPTY: AppState = { nowMs: Date.now(), wallet: { connected: false }, relayer: "up", killSwitch: false, accounts: [], keys: [], statements: [], positions: [], mandate: null, nextRun: null, exitSteps: [] };

async function getJson<T>(url: string): Promise<T | null> {
  try { const r = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" }); return r.ok ? ((await r.json()) as T) : null; } catch { return null; }
}

export function LiveProvider({ children, render }: { children?: ReactNode; render: (s: AppState) => ReactNode }) {
  useSyncExternalStore(subscribeSession, sessionVersion, () => 0);
  useSyncExternalStore(subscribeWallet, () => getWallet(), () => null);
  const [state, setState] = useState<AppState>(EMPTY);
  const [tick, setTick] = useState(0);
  const chainRef = useRef<number | null>(null);
  const bundles = useRef(new Map<number, true>());
  const checked = useRef<Record<number, CheckedStatement>>({});
  const limits = useRef({ perOrderUsd: 500, grossUsd: 5000 });

  const refresh = useCallback(async () => {
    const wallet = getWallet(), masters = currentMasters();
    const chainId = wallet ? await wallet.chainId().catch(() => null) : null;
    chainRef.current = chainId;
    const next: AppState = { ...EMPTY, nowMs: Date.now(), wallet: wallet ? { connected: true, address: wallet.address } : { connected: false } };
    // services: each one optional, none can fail the page
    let relayerUrl = "", statementsUrl = "";
    try { relayerUrl = service("relayer"); } catch { /* unset */ }
    try { statementsUrl = service("statements"); } catch { /* unset */ }
    const [health, latest] = await Promise.all([
      relayerUrl ? getJson<{ ok: boolean }>(`${relayerUrl}/v1/health`) : null,
      statementsUrl ? getJson<{ epoch: number }>(`${statementsUrl}/v1/epochs/latest`) : null,
    ]);
    next.relayer = relayerUrl && !health ? "down" : "up";
    if (latest?.epoch) {
      next.statements = statementRows(latest.epoch, checked.current);
    }
    if (masters.length && chainId !== null) {
      try {
        const c = contractsFor(chainId), toks = tokensFor(chainId);
        const accounts: Account[] = [];
        for (const m of masters) {
          const vs = await vaultsOf(chainId, m.address);
          // todo 29 gap 2: account 1 with no vault yet shows the address to fund (fixed before the vault exists)
          if (!vs.length && (m.index !== 0 || accounts.length)) continue;
          const vault = vs[0] ?? predictedVault(chainId, m.address);
          const balances = await vaultBalances(vault, toks);
          accounts.push({ index: m.index, label: `Account ${m.index + 1}`, master: m.address, vault, opened: vs.length > 0, balances: balances.filter((b) => b.amount !== "0" && b.amount !== "0.0") });
        }
        next.accounts = accounts;
        void c;
      } catch { /* chain unreadable: accounts stay empty, Exit still works */ }
      // enclave status for the first account that has one; unreachable means no key list, nothing else
      const keys: VenueKey[] = [];
      for (const a of next.accounts) {
        const m = masters[a.index];
        if (!shouldAskStatus(m)) continue; // the enclave already said this account has no seat (seats.ts)
        try {
          const s = await enclaveCall<{ killed: boolean; mandateHash: string | null; nextRunAt: number | null; keys?: StatusKey[] }>(m, "GET", `/v1/masters/${m.address.toLowerCase()}/status`);
          next.killSwitch ||= s.killed;
          if (s.mandateHash) next.mandate = { template: "Saved", summary: "A mandate is set.", perOrderUsd: limits.current.perOrderUsd, grossUsd: limits.current.grossUsd };
          keys.push(...keysFromStatus(a.index, s.keys));
          if (a.index === 0 || next.service === undefined) next.service = "seat";
        } catch (e) {
          // no seat is an answer (401), not an outage
          if (a.index === 0 || next.service === undefined) next.service = e instanceof ApiError ? serviceStateOf(e.status, e.code) : "down";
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
    savePasskey: () => savePasskey(),
    unlockPasskey: () => unlockPasskey(),
    async payPlan(planId, periods) { await payPlan(planId, periods); setTick((n) => n + 1); },
    async paidUntil() {
      const w = getWallet();
      if (!w) throw new Error("connect a wallet before this");
      return paidUntil(await w.chainId());
    },
    lock() { clear(); },
    async approve(venue, i) {
      const m = currentMasters()[i];
      if (!m) throw new Error("Connect your wallet and sign the message before this.");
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
    async saveLimits(perOrderUsd, grossUsd) {
      limits.current = { perOrderUsd, grossUsd };
      setState((s) => (s.mandate ? { ...s, mandate: { ...s.mandate, perOrderUsd, grossUsd } } : s));
    },
    async openVault(i, selfSubmit) {
      const m = currentMasters()[i];
      if (!m) throw new Error("Connect your wallet and sign the message before this.");
      const chainId = chainRef.current ?? (await getWallet()?.chainId());
      if (chainId === undefined) throw new Error("Connect a wallet before this.");
      await openVault(m, ACCOUNT_SALT, openPolicy(limits.current), { chainId, selfSubmit });
      setTick((n) => n + 1);
    },
    async saveMandate(template, params) {
      const m = currentMasters()[0];
      if (!m) throw new Error("Connect your wallet and sign the message before this.");
      await setMandate(m, template, params);
      setTick((n) => n + 1);
    },
    async brake(on) {
      // the user's own reduce-only brake (enclave route "reduce-only"): closing and reducing stay open either way
      const m = currentMasters()[0];
      if (!m) throw new Error("Connect your wallet and sign the message before this.");
      await enclaveCall(m, "POST", `/v1/masters/${m.address.toLowerCase()}/reduce-only`, { on });
    },
    async telegramCode(i) {
      const m = currentMasters()[i];
      if (!m) throw new Error("Connect your wallet and sign the message before this.");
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
      const m = currentMasters()[0];
      if (!m) throw new Error("Connect your wallet and sign the message before this.");
      const chainId = chainRef.current ?? (await getWallet()?.chainId());
      if (chainId === undefined) throw new Error("Connect a wallet before this.");
      bundles.current.set(epoch, true);
      const r = await loadStatements(m, epoch, { chainId });
      checked.current[epoch] = { day: r.day, proofOk: r.proofOk };
      setState((s) => ({ ...s, statements: s.statements.map((x) => (x.epoch === epoch ? { ...x, period: r.day, proof: r.proofOk ? "verified" : "failed" } : x)) }));
      return r;
    },
  }), [state.keys]);

  return <ActionsContext.Provider value={actions}>{render(state)}{children}</ActionsContext.Provider>;
}
