// Installed browser wallets, found by EIP-6963: each wallet extension answers "eip6963:requestProvider" with an
// "eip6963:announceProvider" event carrying its name, icon and its own EIP-1193 provider. A wallet that does not
// announce itself is still found through window.ethereum. The chosen provider goes through injectedWallet unchanged:
// the same chain checks, the same one-signature derive and the same exit for every wallet. Nothing here sends anything.
import type { Eip1193 } from "./wallet";

export interface InstalledWallet {
  /** EIP-6963 uuid; "injected" for the window.ethereum fallback */
  id: string;
  name: string;
  /** a data:image URI, or "" when the wallet gave none (remote icon URLs are dropped: they would leak the visit) */
  icon: string;
  rdns: string;
  provider: Eip1193;
}

interface AnnounceDetail { info?: { uuid?: unknown; name?: unknown; icon?: unknown; rdns?: unknown }; provider?: unknown }

const isProvider = (p: unknown): p is Eip1193 => !!p && typeof (p as Eip1193).request === "function";
const safeIcon = (v: unknown): string => (typeof v === "string" && /^data:image\/(svg\+xml|png|jpeg|webp|gif)[;,]/i.test(v) ? v : "");
const text = (v: unknown, max = 60): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

export interface WalletDiscovery {
  /** the wallets found so far: announced ones first, the window.ethereum fallback only when none announced it */
  list(): InstalledWallet[];
  subscribe(f: () => void): () => void;
  stop(): void;
}

/** Start listening for announcements on `win` and ask every wallet to announce itself. */
export function discoverWallets(win: Window = window): WalletDiscovery {
  const found = new Map<string, InstalledWallet>();
  const subs = new Set<() => void>();
  let snapshot: InstalledWallet[] = [];

  const rebuild = () => {
    const announced = [...found.values()];
    const injected = (win as unknown as { ethereum?: unknown }).ethereum;
    const fallback: InstalledWallet[] =
      isProvider(injected) && !announced.some((w) => w.provider === injected)
        ? [{ id: "injected", name: announced.length ? "Other browser wallet" : "Browser wallet", icon: "", rdns: "", provider: injected }]
        : [];
    snapshot = [...announced, ...fallback];
    for (const f of subs) f();
  };

  const onAnnounce = (e: Event) => {
    const d = (e as CustomEvent<AnnounceDetail>).detail;
    if (!d || !isProvider(d.provider)) return;
    const id = text(d.info?.uuid, 100);
    const name = text(d.info?.name);
    if (!id || !name) return;
    const rdns = text(d.info?.rdns, 100);
    // one row per wallet: a wallet that announces twice (or under a new uuid with the same rdns) replaces itself
    for (const [k, w] of found) if (k === id || (rdns && w.rdns === rdns)) found.delete(k);
    found.set(id, { id, name, icon: safeIcon(d.info?.icon), rdns, provider: d.provider });
    rebuild();
  };

  win.addEventListener("eip6963:announceProvider", onAnnounce);
  rebuild();
  win.dispatchEvent(new Event("eip6963:requestProvider"));

  return {
    list: () => snapshot,
    subscribe: (f) => { subs.add(f); return () => { subs.delete(f); }; },
    stop: () => { win.removeEventListener("eip6963:announceProvider", onAnnounce); subs.clear(); },
  };
}
