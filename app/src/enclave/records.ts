// The byte-capped record writer: the second, independent wall behind schema.ts. A record above its cap is never
// sealed; the writer throws before the sealer is called, so no caller can store an oversized record by mistake.
import { type Sealer, utf8 } from "./sealer";

/** What AES-256-GCM sealing adds to a record: 12-byte IV + 16-byte tag (sealer.ts aeadSeal). */
export const SEAL_OVERHEAD_BYTES = 28;
/** Sealed size caps, overhead included. */
export const SEAT_RECORD_MAX_BYTES = 1_024;
export const RUNNER_RECORD_MAX_BYTES = 4_096;
/** The runner's trading book for one master (its queued children, rule state, last reads). Written by the tick
 *  only, never by a request; a master's own orders are all that can grow it. */
export const BOOK_RECORD_MAX_BYTES = 32_768;

export class RecordTooLarge extends Error {
  constructor(readonly bytes: number, readonly cap: number) { super(`record of ${bytes} sealed bytes is over its cap of ${cap}`); }
}

const json = (v: unknown): string => {
  const s = JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
  if (s === undefined) throw new TypeError("record is not serialisable");
  return s;
};

/** Sealed size `value` would have, without sealing it. */
export const sealedSize = (value: unknown): number => utf8(json(value)).byteLength + SEAL_OVERHEAD_BYTES;

export interface RecordWriter<T> {
  readonly capBytes: number;
  /** Seals `value` under `prefix + id` and returns its sealed size. Throws RecordTooLarge, having sealed nothing. */
  write(id: string, value: T): Promise<number>;
}

/** A writer for one kind of record (`prefix`, e.g. "seat/") whose sealed size never passes `capBytes`. */
export function recordWriter<T>(sealer: Sealer, prefix: string, capBytes: number): RecordWriter<T> {
  if (!Number.isSafeInteger(capBytes) || capBytes <= SEAL_OVERHEAD_BYTES) throw new RangeError("bad record cap");
  return {
    capBytes,
    async write(id: string, value: T): Promise<number> {
      const bytes = utf8(json(value));
      const sealed = bytes.byteLength + SEAL_OVERHEAD_BYTES;
      if (sealed > capBytes) throw new RecordTooLarge(sealed, capBytes);
      await sealer.seal(prefix + id, bytes);
      return sealed;
    },
  };
}
