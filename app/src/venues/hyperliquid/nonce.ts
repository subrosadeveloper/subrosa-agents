// Hyperliquid nonces: ms timestamps, strictly increasing per signer, never reused after a restart (R8).
// Seed from the last persisted value; each next() = max(now, last + 1) and is persisted before it is used.
// DR-3: Hyperliquid accepts a nonce only inside about (T - 2 d, T + 1 d). A nonce accepted at time T is below T + 1 d,
// so a last value more than a day ahead of now (a forward clock jump, since fixed) can never have been accepted:
// keeping it would leave every action, closes included, outside the window until real time caught up. Such a value is
// dropped and the source starts again from now (reported through onReseed). Anything less than a day ahead may have
// been accepted, so it is kept and the source keeps climbing from it.
export const HL_MAX_AHEAD_MS = 86_400_000;
export class NonceSource {
  private last: number;
  constructor(private opts: { lastPersisted?: number; persist?: (n: number) => void; now?: () => number; onReseed?: (aheadMs: number) => void } = {}) {
    this.last = opts.lastPersisted ?? 0;
  }
  next = (): number => {
    const now = Math.floor((this.opts.now ?? Date.now)());
    if (this.last - now > HL_MAX_AHEAD_MS) {
      const ahead = this.last - now;
      this.last = now - 1;
      try { this.opts.onReseed?.(ahead); } catch { /* an alert never stops a nonce */ }
    }
    const n = Math.max(now, this.last + 1);
    this.opts.persist?.(n);
    this.last = n;
    return n;
  };
  get lastIssued() { return this.last; }
}
