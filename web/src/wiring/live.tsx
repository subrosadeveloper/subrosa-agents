// Live wiring: builds the AppState the 14a pages render from the chain, the enclave, the relayer, the region service and
// the statements service, and provides the actions. Every read is optional: when a service is down the page shows what
// it can, and the exit never waits on any of them.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatUnits, type Address } from "viem";
import type { AppState, Account, VenueKey, Statement } from "../types";
import { ActionsContext, type Actions } from "./actions";
import { approveArcus, approveHl, setMandate } from "./approvals";
import { enclaveCall } from "./auth";
import { contractsFor, tokensFor } from "./contracts";
import { service } from "./env";
import { exitAll } from "./exit";
import { tokenBalance, vaultsOf } from "./factory";
import { clear, currentMasters, derive, sessionVersion, subscribeSession } from "./session";
import { loadStatements } from "./statements";
import { getWallet, injectedWallet, setWallet, subscribeWallet } from "./wallet";
import { useSyncExternalStore } from "react";

// region starts closed: an unknown region is closed for new risk (R2). Only an explicit {allowed: true} opens it. The
// exit, statements and status never read it.
const EMPTY: AppState = { nowMs: Date.now(), wallet: { connected: false }, region: "closed", relayer: "up", killSwitch: false, accounts: [], keys: [], statements: [], positions: [], mandate: null, nextRun: null, exitSteps: [] };

async function getJson<T>(url: string): Promise<T | null> {
  try { const r = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" }); return r.ok ? ((await r.json()) as T) : null; } catch { return null; }
}

export function LiveProvider({ children, render }: { children?: ReactNode; render: (s: AppState) => ReactNode }) {
  useSyncExternalStore(subscribeSession, sessionVersion);
  useSyncExternalStore(subscribeWallet, () => getWallet());
  const [state, setState] = useState<AppState>(EMPTY);
  const [tick, setTick] = useState(0);
  const chainRef = useRef<number | null>(null);
  const bundles = useRef(new Map<number, true>());

  const refresh = useCallback(async () => {
    const wallet = getWallet(), masters = currentMasters();
    const chainId = wallet ? await wallet.chainId().catch(() => null) : null;
    chainRef.current = chainId;
    const next: AppState = { ...EMPTY, nowMs: Date.now(), wallet: wallet ? { connected: true, address: wallet.address } : { connected: false } };
    // services: each one optional, none can fail the page
    let regionUrl = "", relayerUrl = "", statementsUrl = "";
    try { regionUrl = service("region"); } catch { /* unset */ }
    try { relayerUrl = service("relayer"); } catch { /* unset */ }
    try { statementsUrl = service("statements"); } catch { /* unset */ }
    const [region, health, latest] = await Promise.all([
      regionUrl ? getJson<{ allowed: boolean }>(`${regionUrl}/v1/region`) : null,
      relayerUrl ? getJson<{ ok: boolean }>(`${relayerUrl}/v1/health`) : null,
      statementsUrl ? getJson<{ epoch: number }>(`${statementsUrl}/v1/epochs/latest`) : null,
    ]);
    next.region = region?.allowed === true ? "open" : "closed";
    next.relayer = relayerUrl && !health ? "down" : "up";
    if (latest?.epoch) {
      const eps: Statement[] = [];
      for (let e = latest.epoch; e > Math.max(0, latest.epoch - 5); e--) eps.push({ epoch: e, period: "not opened", proof: "pending", encrypted: true });
      next.statements = eps;
    }
    if (masters.length && chainId !== null) {
      try {
        const c = contractsFor(chainId), toks = tokensFor(chainId);
        const accounts: Account[] = [];
        for (const m of masters) {
          const vs = await vaultsOf(chainId, m.address);
          if (!vs.length) continue;
          const balances = await Promise.all(toks.map(async (t) => ({ token: t.symbol, amount: formatUnits(await tokenBalance(t.address, vs[0]), 6) })));
          accounts.push({ index: m.index, label: `Account ${m.index + 1}`, master: m.address, vault: vs[0], balances: balances.filter((b) => b.amount !== "0") });
        }
        next.accounts = accounts;
        void c;
      } catch { /* chain unreadable: accounts stay empty, Exit still works */ }
      // enclave status for the first account that has one; unreachable means no key list, nothing else
      const keys: VenueKey[] = [];
      for (const a of next.accounts) {
        try {
          const m = masters[a.index];
          const s = await enclaveCall<{ killed: boolean; mandateHash: string | null; nextRunAt: number | null; keyExpiries: { venue: string; validUntilMs: number; expired: boolean }[] }>(m, "GET", `/v1/masters/${m.address.toLowerCase()}/status`);
          next.killSwitch ||= s.killed;
          if (s.mandateHash) next.mandate = { template: "Saved", summary: "A mandate is set.", perOrderUsd: 0, grossUsd: 0 };
          for (const k of s.keyExpiries) keys.push({ id: `${a.index}-${k.venue}`, venue: k.venue === "arcus" ? "Arcus" : "Hyperliquid (trade.xyz)", account: a.index, scope: "", expiresAtMs: k.validUntilMs, status: k.expired ? "expired" : "active" });
        } catch { /* enclave down */ }
      }
      next.keys = keys;
      next.exitSteps = [
        ...next.accounts.map((a) => ({ id: `v${a.index}`, group: "vault" as const, label: `Withdraw from the vault on ${a.label}` })),
        ...keys.map((k) => ({ id: `k${k.id}`, group: "revoke" as const, label: `Revoke the ${k.venue} agent key` })),
      ];
    }
    setState(next);
  }, []);

  useEffect(() => { void refresh(); }, [refresh, tick, sessionVersion()]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);
  useEffect(() => subscribeWallet(() => setTick((n) => n + 1)), []);

  const actions = useMemo<Actions>(() => ({
    async connect() { setWallet(await injectedWallet()); },
    async derive() { await derive(); },
    lock() { clear(); },
    async approve(venue, i) {
      const m = currentMasters()[i];
      if (!m) throw new Error("Sign the message on the Connect page before this.");
      if (venue === "hl") await approveHl(m); else await approveArcus(m, i);
      setTick((n) => n + 1);
    },
    async saveMandate(template, params) {
      const m = currentMasters()[0];
      if (!m) throw new Error("Sign the message on the Connect page before this.");
      await setMandate(m, template, params);
      setTick((n) => n + 1);
    },
    async telegramCode(i) {
      const m = currentMasters()[i];
      if (!m) throw new Error("Sign the message on the Connect page before this.");
      return (await enclaveCall<{ code: string }>(m, "POST", `/v1/masters/${m.address.toLowerCase()}/tg-link`, {})).code;
    },
    async runExit(o, onStep) {
      const keyExpiries = state.keys.filter((k) => k.expiresAtMs).map((k) => ({ venue: k.venue, expiresAtMs: k.expiresAtMs! }));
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
      if (!m) throw new Error("Sign the message on the Connect page before this.");
      const chainId = chainRef.current ?? (await getWallet()?.chainId());
      if (chainId === undefined) throw new Error("Connect a wallet before this.");
      bundles.current.set(epoch, true);
      return loadStatements(m, epoch, { chainId });
    },
  }), [state.keys]);

  return <ActionsContext.Provider value={actions}>{render(state)}{children}</ActionsContext.Provider>;
}
