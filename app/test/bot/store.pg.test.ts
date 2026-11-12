// Runs the Postgres store against a real database when BOT_PG_TEST_URL is set (skips otherwise), and checks it
// behaves exactly like the in-memory store the other bot tests use.
import { describe, expect, test } from "bun:test";
import postgres from "postgres";
import { MemoryStore, pgStore } from "../../src/bot/store";
import type { BotStore, LinkRow } from "../../src/bot/types";

const URL_ = process.env.BOT_PG_TEST_URL;
const rows: LinkRow[] = [
  { chatId: 101, linkId: "lnk-a", tag: "a".repeat(64), createdAt: 1_794_400_000_000 },
  { chatId: 101, linkId: "lnk-b", tag: null, createdAt: 1_794_400_000_500 },
  { chatId: 9_007_199_254_740_000, linkId: "lnk-c", tag: "c".repeat(64), createdAt: 1_794_400_001_000 },
];

async function script(s: BotStore) {
  for (const r of rows) await s.add(r);
  const one = await s.links(101);
  const all = (await s.allLinks()).sort((a, b) => a.linkId.localeCompare(b.linkId));
  const gone = (await s.removeChat(101)).sort();
  const after = await s.links(101);
  const left = await s.allLinks();
  return { one, all, gone, after, left };
}

describe.skipIf(!URL_)("bot pg store", () => {
  test("Postgres store matches the memory store on add, links, removeChat, allLinks (incl. large chat ids, null tags)", async () => {
    const admin = postgres(URL_!, { max: 1 });
    await admin`drop table if exists bot_links`;
    await admin.end();
    const pg = await script(await pgStore(URL_!));
    const mem = await script(new MemoryStore());
    expect(pg).toEqual(mem);
    expect(pg.gone).toEqual(["lnk-a", "lnk-b"]);
    expect(pg.left.map((r) => r.chatId)).toEqual([9_007_199_254_740_000]);
  });

  test("a duplicate link id is refused by the database", async () => {
    const s = await pgStore(URL_!);
    await s.add({ chatId: 7, linkId: "dup", tag: null, createdAt: 1 });
    await expect(s.add({ chatId: 8, linkId: "dup", tag: null, createdAt: 2 })).rejects.toThrow();
  });
});
