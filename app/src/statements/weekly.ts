// The weekly performance attestation (Overview 149: Plus "weekly performance attestation"). Same path as the daily
// statements: built from the verified replay log and read-only venue reads, sealed to each holder's statement key,
// a shuffled tree posted as one ReceiptBoard epoch by the same reporter, root checked against the chain. It is its
// own book (one epoch per week), so the daily sequence is untouched. Week N covers the 7 UTC days starting on day
// 1 + 7(N-1) after the book opened; PnL is NAV now minus NAV at the previous week's attestation (its own NAV memory).
// Only holders on a plan with weekly attestation (Plus) are sealed in; a week with none posts the padding leaf.
// Opening the weekly book on chain is an owner step (ReceiptBoard.openBook with the reporter): until a weekly book id
// is configured this job does not run.
import type { ReplayEntry } from "../enclave/replay";
import { sealBundle, type SealInput } from "./build";
import { buildStatement } from "./content";
import { DAY_MS, StatementsJob, dayStart, isoDay, type JobDeps } from "./job";
import type { EpochBundle } from "./types";

export const WEEK_MS = 7 * DAY_MS;

export interface WeeklyDeps extends JobDeps {
  /** True when this master's subscription includes the weekly attestation (Plus) at `nowMs`. Fails closed: a throw
   *  leaves the holder out of that week. */
  weeklyFor: (masterId: string, nowMs: number) => Promise<boolean>;
}

export class WeeklyAttestationJob extends StatementsJob {
  constructor(private readonly w: WeeklyDeps) { super(w); }

  private firstDay(): number { return dayStart(this.w.bookOpenedMs) + DAY_MS; }
  override epochStartMs(epoch: number): number { return this.firstDay() + (epoch - 1) * WEEK_MS; }
  override epochDay(epoch: number): string { return isoDay(this.epochStartMs(epoch)); }
  /** The last week that has ended at nowMs. */
  override targetEpoch(nowMs: number): number { return Math.max(0, Math.floor((nowMs - this.firstDay()) / WEEK_MS)); }

  override async buildDay(day: string, epoch: number): Promise<EpochBundle> {
    if (day !== this.epochDay(epoch)) throw new Error(`week ${epoch} starts ${this.epochDay(epoch)}, not ${day}`);
    const start = this.epochStartMs(epoch), end = start + WEEK_MS;
    const entries: ReplayEntry[] = [];
    for (let t = start; t < end; t += DAY_MS) entries.push(...(await this.w.log.verified(isoDay(t)))); // throws TamperError
    const inputs: SealInput[] = [];
    for (const h of await this.w.holders()) {
      if (!(await this.w.weeklyFor(h.masterId, end).catch(() => false))) continue;
      const s = await buildStatement({ epoch, day, dayStartMs: start, dayEndMs: end, holder: h, entries, readers: this.w.readers, nav: this.nav });
      inputs.push({ ...(h.tag ? { tag: h.tag } : { secret: h.secret }), recipientPublicKey: h.statementPublicKey, statement: { ...s, kind: "weekly", to: isoDay(end - DAY_MS) } });
    }
    return sealBundle(this.w.bookId, epoch, day, inputs);
  }
}
