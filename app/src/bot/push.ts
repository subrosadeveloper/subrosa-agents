// Pushes. The statement message is identical for everyone (the day is public on the book), so it identifies nobody.
import type { BotDeps, TgSend } from "./types";

export async function statementReady(day: string, d: Pick<BotDeps, "store" | "cfg">): Promise<TgSend[]> {
  const chats = [...new Set((await d.store.allLinks()).map((l) => l.chatId))];
  return chats.map((chatId) => ({ chatId, text: `Your statement for ${day} is ready. Read and check it at ${d.cfg.webOrigin}/statements` }));
}

/** `sent` remembers (link, venue) pairs already told for this expiry window; memory only. The enclave gives a bucket
 *  (ok / this week / expired), judged once a UTC day, never exact days (r2-enclave-05, r3-enclave-02). */
export async function keyExpiring(d: BotDeps, sent: Set<string>): Promise<TgSend[]> {
  const out: TgSend[] = [];
  for (const l of await d.store.allLinks()) {
    const s = await d.enclave.status(l.linkId).catch(() => null);
    for (const k of s?.keys ?? []) {
      const key = `${l.linkId}:${k.venue}`;
      if (k.state !== "ok" && !sent.has(key)) {
        sent.add(key);
        out.push({ chatId: l.chatId, text: k.state === "expired" ? `Agent key for ${k.venue} has expired. Renew it on the website.` : `Agent key for ${k.venue} expires this week. Renew it on the website.` });
      }
      if (k.state === "ok") sent.delete(key);
    }
  }
  return out;
}
