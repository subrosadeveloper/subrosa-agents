// Relayer-wallet nonce manager: sequential, starts from the chain's pending count (survives restart), and binds each
// nonce to exactly one call id so two different calls can never share a nonce. A replacement reuses the nonce for the
// SAME call only.
export const REPLACE_AFTER_MS = 60_000;
/** +12.5%, rounded up, and always at least +1 wei so the node accepts it as a replacement. */
export const bumpFee = (fee: bigint) => (fee * 9n + 7n) / 8n + 1n;

export class NonceManager {
  private next = -1;
  private bound = new Map<number, string>();
  constructor(private readPending: () => Promise<number>) {}

  async init(): Promise<void> {
    this.next = await this.readPending();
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

  peek(): number {
    return this.next;
  }
}
