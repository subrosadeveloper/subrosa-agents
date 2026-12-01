// The keeper: "two backends behind one interface" (DEV-TIPS T:14-18; rows 46, 48, 61).
//   1. direct Hyperliquid API from the enclave (W1): the child goes to the venue adapter, which signs it with the
//      master's approved trade-only agent key and posts it (cloid at-most-once, adapter.ts RC9);
//   2. ElysiumCoreWriter intent emission (W1.5): each HyperCore child "is emitted as an intent through ElysiumCoreWriter
//      with a nonce" (Backend B:181). The predeploy address and ABI are not public until the ArbOS upgrade ships
//      (PORTING-NOTES P:56), so this backend is a stub that refuses every intent with `corewriter_unavailable`.
// "Swap implementations when the ArbOS upgrade lands": the runner takes a KeeperBackend and never names one.
// Callbacks "are async and not atomic with Elysium. Make every callback handler idempotent: dedupe by intent nonce"
// (T:19): CallbackDedupe runs a handler at most once per nonce.
// Exits are not here: the user's exit is master-signed and never passes through the keeper (sdk venues/hyperliquid.ts).
import type { PlaceResult, VenueAdapter, VenueId, VenueOrder } from "./types";

export interface KeeperIntent {
  /** Intent nonce: unique and increasing per keeper; one per child, reused by that child's retries (idempotent). */
  nonce: bigint;
  masterId: string;
  venue: VenueId;
  order: VenueOrder;
}

export type KeeperKind = "hl-api" | "elysium-corewriter";

export interface KeeperBackend {
  readonly kind: KeeperKind;
  /** Submits one child. `adapter` is the master's venue adapter (backend 1 uses it; backend 2 does not). */
  submit(intent: KeeperIntent, adapter: VenueAdapter): Promise<PlaceResult>;
}

/** Backend 1 (W1): the direct Hyperliquid API through the venue adapter. */
export class HlApiKeeper implements KeeperBackend {
  readonly kind = "hl-api" as const;
  submit(intent: KeeperIntent, adapter: VenueAdapter): Promise<PlaceResult> { return adapter.place({ ...intent.order }); }
}

/** Intent nonces: strictly increasing bigints from `start` (the caller's clock in microseconds, so a restart with a
 *  later clock never reuses one). */
export class IntentNonces {
  private last: bigint;
  constructor(start: bigint) {
    if (start < 0n) throw new Error("nonce start must be non-negative");
    this.last = start - 1n;
  }
  next(): bigint { return ++this.last; }
  static fromClockMs(nowMs: number): IntentNonces {
    const ms = Number.isFinite(nowMs) && nowMs > 0 ? Math.floor(nowMs) : 0;
    return new IntentNonces(BigInt(ms) * 1000n);
  }
}

/** Idempotent callback handling: each (master, intent nonce) is handled at most once. Nonces count per master on
 *  chain (lastNonce[master]), so two masters' nonce 1 are two intents, never duplicates. Memory is bounded: past `cap`
 *  entries the oldest is dropped and every nonce of THAT master at or below it counts as handled (a master's nonces only
 *  increase, so a late duplicate of an old intent is still refused); other masters' floors never move. */
export class CallbackDedupe {
  private seen = new Map<string, { master: string; nonce: bigint }>();
  private floors = new Map<string, bigint>();
  constructor(private readonly cap = 100_000) { if (!(cap > 0)) throw new Error("cap must be positive"); }
  private static key(master: string, nonce: bigint): string { return `${master.toLowerCase()}|${nonce}`; }
  /** Runs `fn` if this (master, nonce) was never handled; returns true when it ran. A throwing handler leaves it
   *  unhandled, so the next delivery retries it. `master` defaults to one shared key (single-master callers). */
  async handle(nonce: bigint, fn: () => Promise<void> | void, master = ""): Promise<boolean> {
    if (this.handled(nonce, master)) return false;
    const k = CallbackDedupe.key(master, nonce);
    this.seen.set(k, { master: master.toLowerCase(), nonce });
    try { await fn(); } catch (e) { this.seen.delete(k); throw e; }
    while (this.seen.size > this.cap) {
      const [oldK, old] = this.seen.entries().next().value as [string, { master: string; nonce: bigint }];
      this.seen.delete(oldK);
      if (old.nonce > (this.floors.get(old.master) ?? -1n)) this.floors.set(old.master, old.nonce);
    }
    return true;
  }
  handled(nonce: bigint, master = ""): boolean {
    return nonce <= (this.floors.get(master.toLowerCase()) ?? -1n) || this.seen.has(CallbackDedupe.key(master, nonce));
  }
}

/** `paidWei` / `refundedWei`: the settle's escrow outcome (B:181, B:282): the keeper's gas cost paid from the intent's
 *  reserve, and the rest refunded to the master's escrow (IElysiumCoreWriter.EscrowRefunded). `master`: the intent's
 *  master; nonces are per master on chain, so the dedupe and the totals key on (master, nonce). */
export interface CoreWriterCallback { master: string; nonce: bigint; ok: boolean; code?: string; orderId?: string; paidWei?: bigint; refundedWei?: bigint }

/** Backend 2 (W1.5): ElysiumCoreWriter intent emission. A stub until the predeploy exists: no address, no ABI, so
 *  every submit is refused and nothing is emitted. Its callback handler already dedupes by intent nonce. */
export class CoreWriterKeeper implements KeeperBackend {
  readonly kind = "elysium-corewriter" as const;
  private readonly dedupe: CallbackDedupe;
  /** Escrow totals from handled callbacks only: a duplicate callback never counts twice. */
  readonly escrow = { paidWei: 0n, refundedWei: 0n };
  /** The same totals per master (lower-case address). */
  readonly escrowByMaster = new Map<string, { paidWei: bigint; refundedWei: bigint }>();
  constructor(private readonly onResult: (cb: CoreWriterCallback) => Promise<void> | void, cap?: number) { this.dedupe = new CallbackDedupe(cap); }
  async submit(_intent: KeeperIntent, _adapter: VenueAdapter): Promise<PlaceResult> {
    return { ok: false, code: "corewriter_unavailable", raw: null };
  }
  /** The predeploy's async callback. Delivered twice (or late, out of order): handled once. */
  callback(cb: CoreWriterCallback): Promise<boolean> {
    if (typeof cb.master !== "string" || cb.master === "") return Promise.reject(new Error("callback without master"));
    return this.dedupe.handle(cb.nonce, async () => {
      if ((cb.paidWei ?? 0n) < 0n || (cb.refundedWei ?? 0n) < 0n) throw new Error("negative escrow amount");
      await this.onResult(cb);
      this.escrow.paidWei += cb.paidWei ?? 0n;
      this.escrow.refundedWei += cb.refundedWei ?? 0n;
      const m = cb.master.toLowerCase(), t = this.escrowByMaster.get(m) ?? { paidWei: 0n, refundedWei: 0n };
      this.escrowByMaster.set(m, { paidWei: t.paidWei + (cb.paidWei ?? 0n), refundedWei: t.refundedWei + (cb.refundedWei ?? 0n) });
    }, cb.master);
  }
}
