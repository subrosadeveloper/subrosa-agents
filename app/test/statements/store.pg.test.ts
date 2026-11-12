// Storage: Postgres table epoch_bundles(book_id, epoch, json, data_hash, tx_hash), created by the job at start. A stored
// bundle is never overwritten.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import postgres from "postgres";
import { sealBundle } from "../../src/statements/build";
import { PgStore } from "../../src/statements/store";
import { makeHolder, startPostgres, stmt } from "./helpers";

let pg: Awaited<ReturnType<typeof startPostgres>>;
beforeAll(async () => { pg = await startPostgres(); }, 60_000);
afterAll(async () => { await pg?.stop(); }, 30_000);
const BOOK = `0x${"Ab".repeat(32)}` as const;

describe("PgStore", () => {
  test("schema created at init (twice is fine); put, get, setTx, latestPosted; the first bundle for an epoch wins", async () => {
    const st = new PgStore(pg.url);
    await st.init(); await st.init();
    const h = makeHolder(0).holder;
    const b1 = sealBundle(BOOK, 1, "2026-11-02", [{ secret: h.secret, recipientPublicKey: h.statementPublicKey, statement: stmt(1) }]);
    const b1b = sealBundle(BOOK, 1, "2026-11-02", [{ secret: h.secret, recipientPublicKey: h.statementPublicKey, statement: stmt(1) }]);
    expect((await st.put(b1)).bundle.root).toBe(b1.root);
    expect((await st.put(b1b)).bundle.root).toBe(b1.root); // never overwritten
    expect(await st.latestPosted(BOOK)).toBe(0);
    await st.setTx(BOOK, 1, `0x${"01".repeat(32)}`);
    await st.put(sealBundle(BOOK, 2, "2026-11-03", []));
    expect(await st.latestPosted(BOOK)).toBe(1);
    expect((await st.get(BOOK, 1))!.txHash).toBe(`0x${"01".repeat(32)}`);
    expect(await st.get(BOOK, 3)).toBeNull();
    const sql = postgres(pg.url, { max: 1 });
    const cols = await sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'epoch_bundles' ORDER BY ordinal_position`;
    expect(cols.map((c) => c.column_name)).toEqual(["book_id", "epoch", "json", "data_hash", "tx_hash", "created_at"]);
    await sql.end(); await st.close();
  });
});
