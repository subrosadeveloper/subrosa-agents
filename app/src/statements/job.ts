// The daily statements job. Epoch 1 = the first UTC day after the book opens; epoch N = day N. Each run posts
// lastEpoch + 1, then the next, up to the last finished day: one tx each, in order, never a past epoch twice (R4).
// It refuses to run when the reporter differs from the book's reporter on chain (R8); a broken replay log stops it
// before anything is posted.
import { TamperError, type ReplayEntry, type ReplayLog } from "../enclave/replay";
import type { ReporterSigner } from "../enclave/vault";
import { sealBundle, type SealInput } from "./build";
import { Board, postEpoch } from "./chain";
import { buildStatement, memoryNav, type NavMemory, type VenueReader } from "./content";
import type { Holder } from "./holders";
import type { BundleStore } from "./store";
import type { EpochBundle, Hex } from "./types";
import { hype } from "../relayer/runway";

export const DAY_MS = 86_400_000;
export const RUN_AT_UTC_MS = 15 * 60_000; // 00:15 UTC
export const RUNWAY_ALERT_DAYS = 7;

export class ReporterMismatchError extends Error {}

export interface JobDeps {
  bookId: Hex; board: Board; reporter: ReporterSigner; store: BundleStore; log: ReplayLog;
  holders: () => Promise<Holder[]>; readers: Record<string, VenueReader>;
  /** Any instant on the UTC day the book was opened. */
  bookOpenedMs: number;
  alert: (msg: string) => void; nav?: NavMemory;
}

export const dayStart = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS;
export const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export class StatementsJob {
  protected nav: NavMemory;
  constructor(protected d: JobDeps) { this.nav = d.nav ?? memoryNav(); }

  epochStartMs(epoch: number): number { return dayStart(this.d.bookOpenedMs) + epoch * DAY_MS; }
  epochDay(epoch: number): string { return isoDay(this.epochStartMs(epoch)); }
  /** The last epoch whose day has ended at nowMs. */
  targetEpoch(nowMs: number): number { return Math.max(0, Math.floor((nowMs - dayStart(this.d.bookOpenedMs)) / DAY_MS) - 1); }

  /** "ok" when our reporter is the book's; "rotation-pending" when a queued rotation names us (wait and alert). */
  async checkReporter(): Promise<"ok" | "rotation-pending"> {
    const b = await this.d.board.book(this.d.bookId);
    const me = this.d.reporter.address.toLowerCase();
    if (b.reporter.toLowerCase() === me) return "ok";
    const p = await this.d.board.pending(this.d.bookId);
    if (p.eta && p.reporter.toLowerCase() === me) return "rotation-pending";
    throw new ReporterMismatchError("reporter does not match the book's reporter on chain");
  }

  async buildDay(day: string, epoch: number): Promise<EpochBundle> {
    if (day !== this.epochDay(epoch)) throw new Error(`epoch ${epoch} is day ${this.epochDay(epoch)}, not ${day}`);
    const entries: ReplayEntry[] = await this.d.log.verified(day); // throws TamperError on a broken chain
    const start = this.epochStartMs(epoch), end = start + DAY_MS;
    const inputs: SealInput[] = [];
    for (const h of await this.d.holders()) {
      const statement = await buildStatement({ epoch, day, dayStartMs: start, dayEndMs: end, holder: h, entries, readers: this.d.readers, nav: this.nav });
      inputs.push({ ...(h.tag ? { tag: h.tag } : { secret: h.secret }), recipientPublicKey: h.statementPublicKey, statement });
    }
    return sealBundle(this.d.bookId, epoch, day, inputs);
  }

  async runJob(nowMs: number): Promise<{ posted: number[]; skipped: string }> {
    const posted: number[] = [];
    if ((await this.checkReporter()) === "rotation-pending") {
      this.d.alert("reporter rotation pending: statements wait until it applies");
      return { posted, skipped: "reporter rotation pending" };
    }
    const target = this.targetEpoch(nowMs);
    let last = (await this.d.board.book(this.d.bookId)).lastEpoch;
    if (last >= target) return { posted, skipped: "up to date" };
    let lastTx: Hex | null = null;
    while (last < target) {
      const epoch = last + 1, day = this.epochDay(epoch);
      let stored = await this.d.store.get(this.d.bookId, epoch);
      if (!stored) {
        let b: EpochBundle;
        try { b = await this.buildDay(day, epoch); } catch (e) {
          if (e instanceof TamperError) { this.d.alert(`replay log broken for ${day}: job stopped, nothing posted`); return { posted, skipped: `replay log broken for ${day}` }; }
          throw e;
        }
        stored = await this.d.store.put(b);
      }
      let tx: Hex;
      try { tx = await postEpoch(stored.bundle, this.d.reporter, this.d.board); } catch (e) {
        this.d.alert(`post failed for epoch ${epoch}: it posts late, in order, on the next run`);
        return { posted, skipped: `post failed at epoch ${epoch}` };
      }
      await this.d.store.setTx(this.d.bookId, epoch, tx);
      const onChain = await this.d.board.root(this.d.bookId, epoch);
      if (onChain.root !== stored.bundle.root || onChain.dataHash !== stored.bundle.dataHash) throw new Error(`epoch ${epoch} on chain differs from the stored bundle`);
      posted.push(epoch); last = epoch; lastTx = tx;
    }
    if (lastTx) await this.checkRunway(lastTx);
    return { posted, skipped: "" };
  }

  /** One post per day: runway = balance / cost of the last post. */
  async checkRunway(tx: Hex): Promise<number> {
    const c = this.d.board.client;
    const [r, bal] = await Promise.all([c.getTransactionReceipt({ hash: tx }), c.getBalance({ address: this.d.reporter.address })]);
    const cost = r.gasUsed * r.effectiveGasPrice;
    const days = cost > 0n ? Number(bal / cost) : Infinity;
    if (days < RUNWAY_ALERT_DAYS) this.d.alert(`reporter gas low: about ${days} days of posts left (${hype(bal)} HYPE); top up the reporter with HYPE`);
    return days;
  }
}

let bound: StatementsJob | null = null;
export function bindStatements(j: StatementsJob): void { bound = j; }
const job = () => { if (!bound) throw new Error("statements job not bound"); return bound; };
export const buildDay = (day: string, epoch: number) => job().buildDay(day, epoch);
export const runJob = (nowMs: number) => job().runJob(nowMs);
