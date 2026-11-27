// Relayer-wallet nonce manager: sequential, starts from the chain's pending count (survives restart), and binds each
// nonce to exactly one call id so two different calls can never share a nonce. A replacement reuses the nonce for the
// SAME call only.
/** Elysium makes a block about every 150 ms (live average, elysium-facts 1.5): a tx not mined in 15 s (about 100
 *  blocks) is stuck, not slow, and is replaced with a bumped fee. */
export const REPLACE_AFTER_MS = 15_000;
/** +12.5%, rounded up, and always at least +1 wei so the node accepts it as a replacement. */
export const bumpFee = (fee: bigint) => (fee * 9n + 7n) / 8n + 1n;

export class NonceManager {
  private next = -1;
  private bound = new Map<number, string>();
  constructor(private readPending: () => Promise<number>) {}

  private stale = false;

  async init(): Promise<void> {
    const n = await this.readPending();
    if (this.stale) for (const k of [...this.bound.keys()]) if (k >= n) this.bound.delete(k);
    this.stale = false;
    this.next = n;
  }

  /** Allocates the next nonce for `callId`. */
  async take(callId: string): Promise<number> {
    if (this.next < 0) await this.init();
    const n = this.next++;
    this.bind(n, callId);
    return n;
  }

  /** Records nonce -> call; refuses a second, different call on a nonce. */
  bind(n: number, callId: string): void {
    const cur = this.bound.get(n);
    if (cur !== undefined && cur !== callId) throw new Error(`nonce ${n} already bound to another call`);
    this.bound.set(n, callId);
  }

  callFor(n: number): string | undefined {
    return this.bound.get(n);
  }

  /** Gives back the most recent nonce when its tx never reached the node (send error before broadcast). */
  release(n: number, callId: string): void {
    if (n === this.next - 1 && this.bound.get(n) === callId) {
      this.bound.delete(n);
      this.next = n;
    }
  }

  /** Forget the local counter: the next take() re-reads the chain's pending count. Used after any send that did not
   *  clearly succeed or clearly fail before broadcast, so a used nonce can never be handed out again (r1-relayer-04).
   *  Bindings at or above the new start are dropped on that read; bindings below it stay (their txs are known). */
  invalidate(): void {
    this.next = -1;
    this.stale = true;
  }

  peek(): number {
    return this.next;
  }
}
