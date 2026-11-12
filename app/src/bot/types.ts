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
  /** RC18: a count only; the enclave never sends per-symbol notionals to the bot. */
  openPositions: number;
  pnlRounded: number;
  killed: boolean;
  keyExpiries: { venue: string; daysLeft: number }[];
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
