// Hyperliquid nonces: ms timestamps, strictly increasing per signer, never reused after a restart (R8).
// Seed from the last persisted value; each next() = max(now, last + 1) and is persisted before it is used.
export class NonceSource {
  private last: number;
  constructor(private opts: { lastPersisted?: number; persist?: (n: number) => void; now?: () => number } = {}) {
    this.last = opts.lastPersisted ?? 0;
  }
  next = (): number => {
    const now = Math.floor((this.opts.now ?? Date.now)());
    const n = Math.max(now, this.last + 1);
    this.opts.persist?.(n);
    this.last = n;
    return n;
  };
  get lastIssued() { return this.last; }
}
