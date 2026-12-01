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

/** Idempotent callback handling: each intent nonce is handled at most once. Memory is bounded: past `cap` nonces the
 *  oldest is dropped and every nonce at or below it counts as handled (nonces only increase, so a late duplicate of an
 *  old intent is still refused). */
export class CallbackDedupe {
  private seen = new Set<bigint>();
  private floor = -1n;
  constructor(private readonly cap = 100_000) { if (!(cap > 0)) throw new Error("cap must be positive"); }
  /** Runs `fn` if this nonce was never handled; returns true when it ran. A throwing handler leaves the nonce
   *  unhandled, so the next delivery retries it. */
  async handle(nonce: bigint, fn: () => Promise<void> | void): Promise<boolean> {
    if (nonce <= this.floor || this.seen.has(nonce)) return false;
    this.seen.add(nonce);
    try { await fn(); } catch (e) { this.seen.delete(nonce); throw e; }
    while (this.seen.size > this.cap) {
      const oldest = this.seen.values().next().value as bigint;
      this.seen.delete(oldest);
      if (oldest > this.floor) this.floor = oldest;
    }
    return true;
  }
  handled(nonce: bigint): boolean { return nonce <= this.floor || this.seen.has(nonce); }
}

/** `paidWei` / `refundedWei`: the settle's escrow outcome (B:181, B:282): the keeper's gas cost paid from the intent's
 *  reserve, and the rest refunded to the master's escrow (IElysiumCoreWriter.EscrowRefunded). */
export interface CoreWriterCallback { nonce: bigint; ok: boolean; code?: string; orderId?: string; paidWei?: bigint; refundedWei?: bigint }

/** Backend 2 (W1.5): ElysiumCoreWriter intent emission. A stub until the predeploy exists: no address, no ABI, so
 *  every submit is refused and nothing is emitted. Its callback handler already dedupes by intent nonce. */
export class CoreWriterKeeper implements KeeperBackend {
  readonly kind = "elysium-corewriter" as const;
  private readonly dedupe: CallbackDedupe;
  /** Escrow totals from handled callbacks only: a duplicate callback never counts twice. */
  readonly escrow = { paidWei: 0n, refundedWei: 0n };
  constructor(private readonly onResult: (cb: CoreWriterCallback) => Promise<void> | void, cap?: number) { this.dedupe = new CallbackDedupe(cap); }
  async submit(_intent: KeeperIntent, _adapter: VenueAdapter): Promise<PlaceResult> {
    return { ok: false, code: "corewriter_unavailable", raw: null };
  }
  /** The predeploy's async callback. Delivered twice (or late, out of order): handled once. */
  callback(cb: CoreWriterCallback): Promise<boolean> {
    return this.dedupe.handle(cb.nonce, async () => {
      if ((cb.paidWei ?? 0n) < 0n || (cb.refundedWei ?? 0n) < 0n) throw new Error("negative escrow amount");
      await this.onResult(cb);
      this.escrow.paidWei += cb.paidWei ?? 0n;
      this.escrow.refundedWei += cb.refundedWei ?? 0n;
    });
  }
}
