// One Hyperliquid REST budget per process (RC10). Hyperliquid limits REST traffic to 1200 weight per minute per IP
// (docs: exchange actions weigh 1; clearinghouseState, allMids, l2Book, orderStatus, spotClearinghouseState and
// exchangeStatus weigh 2; userRole 60; other info requests 20). Every adapter on the enclave's IP, and the price feed and
// market data (P-H-04, at read priority), draw from the same
// token bucket, sized so any 60 s window stays below the venue limit. A 429 pauses the whole bucket (shared
// backoff) instead of each request retrying on its own. Waiters are served by priority (reduce-only and cancels
// first, then other orders, then reads) and round-robin across masters within a priority, so one master's load
// never stalls another's.
export const HL_IP_WEIGHT_PER_MIN = 1200;
export const HL_BUDGET_PER_MIN = 900; //  refill rate
export const HL_BUDGET_BURST = 200; //    bucket size; any 60 s window <= burst + per-min = 1100 < 1200

export const PRIO_CLOSE = 0; // reduce-only orders, their reads, cancels
export const PRIO_ORDER = 1; // opening orders and their reads
export const PRIO_READ = 2; //  positions, equity, fills, metadata
export type Priority = typeof PRIO_CLOSE | typeof PRIO_ORDER | typeof PRIO_READ;

const LIGHT = new Set(["l2Book", "allMids", "clearinghouseState", "orderStatus", "spotClearinghouseState", "exchangeStatus"]);
export function infoWeight(type: unknown): number {
  if (typeof type === "string" && LIGHT.has(type)) return 2;
  if (type === "userRole") return 60;
  return 20;
}
export const EXCHANGE_WEIGHT = 1;

interface Waiter { w: number; resolve: () => void; reject: (e: unknown) => void; signal?: AbortSignal }

export class HlBudget {
  readonly perMin: number;
  readonly burst: number;
  private tokens: number;
  private last: number;
  private pausedUntil = 0;
  private queues: Array<Map<string, Waiter[]>> = [new Map(), new Map(), new Map()];
  private pumping = false;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;

  constructor(o: { perMin?: number; burst?: number; now?: () => number; sleep?: (ms: number) => Promise<void> } = {}) {
    this.perMin = o.perMin ?? HL_BUDGET_PER_MIN;
    this.burst = o.burst ?? HL_BUDGET_BURST;
    this.now = o.now ?? Date.now;
    this.sleep = o.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
    this.tokens = this.burst;
    this.last = this.now();
  }

  /** Resolves when `weight` may be spent now. `key` is the master (fairness unit). */
  acquire(weight: number, prio: Priority, key: string, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(new Error("aborted"));
      const q = this.queues[prio]!;
      const list = q.get(key);
      const w: Waiter = { w: Math.min(Math.max(weight, 0), this.burst), resolve, reject, signal };
      if (list) list.push(w); else q.set(key, [w]);
      void this.pump();
    });
  }

  /** A 429 from the venue: everyone waits `ms` (shared backoff). */
  penalize(ms: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, this.now() + ms);
  }

  pending(): number {
    let n = 0;
    for (const q of this.queues) for (const l of q.values()) n += l.length;
    return n;
  }

  private refill() {
    const t = this.now();
    this.tokens = Math.min(this.burst, this.tokens + ((t - this.last) * this.perMin) / 60_000);
    this.last = t;
  }

  private head(): { q: Map<string, Waiter[]>; key: string; w: Waiter } | null {
    for (const q of this.queues) {
      for (const [key, list] of q) {
        while (list.length && list[0]!.signal?.aborted) list.shift()!.reject(new Error("aborted"));
        if (list.length) return { q, key, w: list[0]! };
        q.delete(key);
      }
    }
    return null;
  }

  private async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (;;) {
        const h = this.head();
        if (!h) break;
        const t = this.now();
        if (t < this.pausedUntil) { await this.sleep(this.pausedUntil - t); continue; }
        this.refill();
        if (this.tokens < h.w.w) { await this.sleep(Math.max(1, Math.ceil(((h.w.w - this.tokens) * 60_000) / this.perMin))); continue; }
        this.tokens -= h.w.w;
        const list = h.q.get(h.key)!;
        list.shift();
        h.q.delete(h.key); // round-robin: this master goes to the back of its priority
        if (list.length) h.q.set(h.key, list);
        h.w.resolve();
      }
    } finally {
      this.pumping = false;
    }
  }
}

const shared = new Map<string, HlBudget>();
/** The process-wide budget for one API host (all masters on this IP share it). */
export function sharedHlBudget(api: string): HlBudget {
  let b = shared.get(api);
  if (!b) { b = new HlBudget(); shared.set(api, b); }
  return b;
}
