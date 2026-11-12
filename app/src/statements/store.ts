// Bundle storage: Postgres table epoch_bundles(book_id, epoch, json, data_hash, tx_hash). A stored bundle is never
// overwritten: after a crash between store and post, the same bundle is posted (one bundle per epoch, ever).
import postgres from "postgres";
import type { EpochBundle, Hex } from "./types";

export interface StoredBundle { bundle: EpochBundle; json: string; txHash: Hex | null }
export interface BundleStore {
  init(): Promise<void>;
  /** Inserts if absent; returns whatever is stored for that epoch (the existing row wins). */
  put(b: EpochBundle): Promise<StoredBundle>;
  get(bookId: Hex, epoch: number): Promise<StoredBundle | null>;
  setTx(bookId: Hex, epoch: number, tx: Hex): Promise<void>;
  /** Highest epoch with a recorded post tx. */
  latestPosted(bookId: Hex): Promise<number>;
  close(): Promise<void>;
}

export const SCHEMA = `CREATE TABLE IF NOT EXISTS epoch_bundles (
  book_id text NOT NULL, epoch integer NOT NULL CHECK (epoch >= 1), json text NOT NULL, data_hash text NOT NULL,
  tx_hash text, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (book_id, epoch))`;

const row = (json: string, tx: string | null): StoredBundle => ({ bundle: JSON.parse(json), json, txHash: (tx as Hex) ?? null });

export class MemoryStore implements BundleStore {
  private m = new Map<string, { json: string; tx: Hex | null }>();
  private k = (b: string, e: number) => `${b.toLowerCase()}|${e}`;
  async init() {}
  async put(b: EpochBundle) {
    const k = this.k(b.bookId, b.epoch);
    if (!this.m.has(k)) this.m.set(k, { json: JSON.stringify(b), tx: null });
    const r = this.m.get(k)!;
    return row(r.json, r.tx);
  }
  async get(bookId: Hex, epoch: number) { const r = this.m.get(this.k(bookId, epoch)); return r ? row(r.json, r.tx) : null; }
  async setTx(bookId: Hex, epoch: number, tx: Hex) { const r = this.m.get(this.k(bookId, epoch)); if (!r) throw new Error("no bundle"); r.tx = tx; }
  async latestPosted(bookId: Hex) {
    let n = 0;
    for (const [k, r] of this.m) if (k.startsWith(`${bookId.toLowerCase()}|`) && r.tx) n = Math.max(n, Number(k.split("|")[1]));
    return n;
  }
  async close() {}
}

export class PgStore implements BundleStore {
  private sql: postgres.Sql;
  constructor(url: string) { this.sql = postgres(url, { max: 2, onnotice: () => {} }); }
  async init() { await this.sql.unsafe(SCHEMA); }
  async put(b: EpochBundle) {
    const json = JSON.stringify(b);
    await this.sql`INSERT INTO epoch_bundles (book_id, epoch, json, data_hash) VALUES (${b.bookId.toLowerCase()}, ${b.epoch}, ${json}, ${b.dataHash})
      ON CONFLICT (book_id, epoch) DO NOTHING`;
    return (await this.get(b.bookId, b.epoch))!;
  }
  async get(bookId: Hex, epoch: number) {
    const r = await this.sql`SELECT json, tx_hash FROM epoch_bundles WHERE book_id = ${bookId.toLowerCase()} AND epoch = ${epoch}`;
    return r.length ? row(r[0].json, r[0].tx_hash) : null;
  }
  async setTx(bookId: Hex, epoch: number, tx: Hex) {
    await this.sql`UPDATE epoch_bundles SET tx_hash = ${tx} WHERE book_id = ${bookId.toLowerCase()} AND epoch = ${epoch}`;
  }
  async latestPosted(bookId: Hex) {
    const r = await this.sql`SELECT coalesce(max(epoch), 0) AS n FROM epoch_bundles WHERE book_id = ${bookId.toLowerCase()} AND tx_hash IS NOT NULL`;
    return Number(r[0].n);
  }
  async close() { await this.sql.end({ timeout: 2 }); }
}
