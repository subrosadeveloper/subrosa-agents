import postgres from "postgres";
import type { BotStore, LinkRow } from "./types";

export class MemoryStore implements BotStore {
  rows: LinkRow[] = [];
  async links(c: number) { return this.rows.filter((r) => r.chatId === c).map((r) => ({ ...r })); }
  async add(r: LinkRow) { this.rows.push({ ...r }); }
  async removeChat(c: number) { const gone = this.rows.filter((r) => r.chatId === c).map((r) => r.linkId); this.rows = this.rows.filter((r) => r.chatId !== c); return gone; }
  async allLinks() { return this.rows.map((r) => ({ ...r })); }
}

/** The bot's table, also created by src/bin/migrate.ts before the first start. */
export const BOT_SCHEMA = "create table if not exists bot_links (chat_id bigint not null, link_id text not null primary key, tag text, created_at bigint not null)";

/** bot_links(chat_id, link_id, tag, created_at). tag is the salted hash made in the browser; the bot cannot reverse it. */
export async function pgStore(url: string): Promise<BotStore> {
  const sql = postgres(url, { max: 2 });
  await sql.unsafe(BOT_SCHEMA);
  const row = (r: any): LinkRow => ({ chatId: Number(r.chat_id), linkId: r.link_id, tag: r.tag, createdAt: Number(r.created_at) });
  return {
    links: async (c) => (await sql`select * from bot_links where chat_id = ${c} order by created_at`).map(row),
    add: async (r) => { await sql`insert into bot_links (chat_id, link_id, tag, created_at) values (${r.chatId}, ${r.linkId}, ${r.tag}, ${r.createdAt})`; },
    removeChat: async (c) => (await sql`delete from bot_links where chat_id = ${c} returning link_id`).map((r: any) => r.link_id as string),
    allLinks: async () => (await sql`select * from bot_links`).map(row),
  };
}
