// Pure core: one Telegram update in, messages out. No network here; the enclave and storage are injected.
// The bot only reads. Every action that moves money or keys is a link to the website, where the user's wallet signs.
import * as C from "./copy";
import type { BotDeps, LinkStatus, TgSend, TgUpdate } from "./types";

const HOUR = 3_600_000;
const CODE = /^[A-Za-z0-9_-]{6,16}$/;
const TAG = /^[0-9a-f]{64}$/;

function throttled(chatId: number, d: BotDeps): boolean {
  const t = d.now(), recent = (d.tries.get(chatId) ?? []).filter((x) => t - x < HOUR);
  d.tries.set(chatId, recent);
  return recent.length >= C.TRIES_PER_HOUR;
}
function wrong(chatId: number, d: BotDeps) { const l = d.tries.get(chatId) ?? []; l.push(d.now()); d.tries.set(chatId, l); }

export function describeStatus(n: number, s: LinkStatus): string {
  const open = Object.values(s.positions).filter((v) => Math.abs(v) > 0).length;
  const pnl = Math.round(s.pnlRounded);
  const change = pnl === 0 ? "about 0 USD" : `${pnl > 0 ? "up" : "down"} about ${Math.abs(pnl)} USD`;
  const lines = [
    `Account ${n}`,
    `Mandate: ${s.mandate ?? "none set"}`,
    `Open positions: ${open}`,
    `Today: ${change}`,
    `Reduce-only brake: ${s.killed ? "on" : "off"}`,
  ];
  for (const k of s.keyExpiries) lines.push(`Agent key for ${k.venue}: ${k.daysLeft} day${k.daysLeft === 1 ? "" : "s"} left`);
  return lines.join("\n");
}

export async function handleUpdate(u: TgUpdate, d: BotDeps): Promise<TgSend[]> {
  const m = u.message;
  if (!m || m.chat.type !== "private" || typeof m.text !== "string") return []; // private chats only
  const chatId = m.chat.id;
  const [rawCmd, ...args] = m.text.trim().split(/\s+/);
  const cmd = (rawCmd ?? "").split("@")[0].toLowerCase();
  const say = (text: string): TgSend[] => [{ chatId, text }];
  const web = d.cfg.webOrigin;

  switch (cmd) {
    case "/start": case "/help": return say(C.START);

    case "/exit": // answered from config alone, so it works when the enclave is down
      return say(`You can leave at any time, with or without this bot.\nExit page: ${web}/exit\nGuide for leaving without the website: ${d.cfg.guideUrl}`);

    case "/pause": return say(`To switch your agent to reduce-only, open ${web}/status and sign with your wallet. This bot cannot pause anything.`);

    case "/link": {
      if (throttled(chatId, d)) return []; // silence after too many wrong tries
      const [code, tag] = args;
      if (!code) return say(C.LINK_USAGE);
      if (!CODE.test(code) || (tag !== undefined && !TAG.test(tag))) { wrong(chatId, d); return say(C.LINK_BAD); }
      const have = await d.store.links(chatId);
      if (have.length >= 3) return say(C.LINK_FULL);
      if (tag && have.some((h) => h.tag === tag)) return say(C.LINK_DUP);
      const r = await d.enclave.redeem(code);
      if (!r.ok) {
        if (r.reason === "down") return say(C.LINK_DOWN);
        wrong(chatId, d); return say(C.LINK_BAD);
      }
      await d.store.add({ chatId, linkId: r.linkId, tag: tag ?? null, createdAt: d.now() });
      d.log("link added");
      return say(C.LINKED(have.length + 1));
    }

    case "/status": case "/mandate": {
      const links = await d.store.links(chatId);
      if (!links.length) return say(C.NO_LINK);
      const out: string[] = [];
      for (const [i, l] of links.entries()) {
        const s = await d.enclave.status(l.linkId).catch(() => null);
        if (!s) { out.push(`Account ${i + 1}: ${C.STATUS_DOWN}`); continue; }
        out.push(cmd === "/status" ? describeStatus(i + 1, s) : `Account ${i + 1}: mandate ${s.mandate ?? "none set"}`);
      }
      if (cmd === "/mandate") out.push(`Limits and changes: ${web}/mandate (read here, edit and sign there).`);
      return say(out.join("\n\n"));
    }

    case "/unlink": {
      const ids = await d.store.removeChat(chatId); // local rows go first so pushes stop even if the enclave is slow
      for (const id of ids) await d.enclave.unlink(id).catch(() => false);
      d.log("unlinked");
      return say(C.UNLINKED);
    }
    default: return say(C.UNKNOWN);
  }
}
