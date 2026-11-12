// Bot types. Telegram shapes are the minimum the bot reads: it never reads usernames, names or phone numbers.
export interface TgUpdate {
  update_id: number;
  message?: { chat: { id: number; type: string }; text?: string };
}
export interface TgSend { chatId: number; text: string }

export interface LinkRow { chatId: number; linkId: string; tag: string | null; createdAt: number }

/** Minimal storage: chat id, random link id, optional browser-made salted hash, timestamp. Nothing else. */
export interface BotStore {
  links(chatId: number): Promise<LinkRow[]>;
  add(row: LinkRow): Promise<void>;
  removeChat(chatId: number): Promise<string[]>;
  allLinks(): Promise<LinkRow[]>;
}

export interface LinkStatus {
  mandate: string | null;
  /** r2-enclave-05: coarse buckets only, from an enclave snapshot at most an hour old. Never per-symbol notionals,
   *  exact equity, exact counts or exact key days. */
  positions: "none" | "1-3" | "4+";
  /** Drawdown from the account's peak equity (not today's PnL). */
  drawdown: "none" | "under 1%" | "1-5%" | "over 5%";
  /** r3-enclave-02: judged once per UTC day against a per-key threshold (about a week, never exact). The brake state
   *  is not sent to the bot: the website shows it. */
  keys: { venue: string; state: "ok" | "this week" | "expired" }[];
}
export type RedeemResult = { ok: true; linkId: string } | { ok: false; reason: "bad_code" | "down" };

/** The only things the bot asks the enclave: redeem a one-time code, read the rounded status of a link id, delete a link id. */
export interface EnclaveClient {
  redeem(code: string): Promise<RedeemResult>;
  status(linkId: string): Promise<LinkStatus | null>;
  unlink(linkId: string): Promise<boolean>;
}

export interface BotConfig { webOrigin: string; guideUrl: string }

export interface BotDeps {
  store: BotStore;
  enclave: EnclaveClient;
  cfg: BotConfig;
  now: () => number;
  /** log lines carry event names only, never chat ids or text */
  log: (line: string) => void;
  /** wrong-code attempts per chat, in memory only */
  tries: Map<number, number[]>;
}
