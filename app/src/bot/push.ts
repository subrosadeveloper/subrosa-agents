// Pushes. The statement message is identical for everyone (the day is public on the book), so it identifies nobody.
import type { BotDeps, TgSend } from "./types";

export async function statementReady(day: string, d: Pick<BotDeps, "store" | "cfg">): Promise<TgSend[]> {
  const chats = [...new Set((await d.store.allLinks()).map((l) => l.chatId))];
  return chats.map((chatId) => ({ chatId, text: `Your statement for ${day} is ready. Read and check it at ${d.cfg.webOrigin}/statements` }));
}

/** `sent` remembers (link, venue) pairs already told for this expiry window; memory only. */
export async function keyExpiring(d: BotDeps, sent: Set<string>, days = 3): Promise<TgSend[]> {
  const out: TgSend[] = [];
  for (const l of await d.store.allLinks()) {
    const s = await d.enclave.status(l.linkId).catch(() => null);
    for (const k of s?.keyExpiries ?? []) {
      const key = `${l.linkId}:${k.venue}`;
      if (k.daysLeft <= days && !sent.has(key)) { sent.add(key); out.push({ chatId: l.chatId, text: `Agent key for ${k.venue} expires in ${k.daysLeft} day${k.daysLeft === 1 ? "" : "s"}. Renew it on the website.` }); }
      if (k.daysLeft > days) sent.delete(key);
    }
  }
  return out;
}
