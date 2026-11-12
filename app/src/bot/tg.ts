// Telegram Bot API over fetch (long polling). The token lives only in this module's closure.
import type { TgSend, TgUpdate } from "./types";

export function tgApi(token: string, f: typeof fetch = fetch, base = "https://api.telegram.org") {
  const call = async (method: string, body: object) => {
    const r = await f(`${base}/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`telegram ${method} http ${r.status}`); // never include the url: it holds the token
    return ((await r.json()) as { result: unknown }).result;
  };
  return {
    async updates(offset: number, timeoutS = 25): Promise<TgUpdate[]> {
      return (await call("getUpdates", { offset, timeout: timeoutS, allowed_updates: ["message"] })) as TgUpdate[];
    },
    async send(m: TgSend) { await call("sendMessage", { chat_id: m.chatId, text: m.text, disable_web_page_preview: true }); },
  };
}
