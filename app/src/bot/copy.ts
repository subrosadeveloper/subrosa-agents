// All user-facing copy. Checked against the spec's banned list in test/bot/copy.banned.test.ts.
export const MAX_LINKS = 3;
export const TRIES_PER_HOUR = 5;

export const START = [
  "This bot shows the status of your Subrosa account and tells you when a statement is ready.",
  "It cannot trade, pause, move funds or sign anything, and it never asks for keys or a seed phrase. Anything that signs is a link to the website, where your own wallet signs.",
  "",
  "Commands: /link, /status, /mandate, /pause, /exit, /unlink",
  "To link a chat, open the website, choose Link Telegram, and send the line it shows you here.",
].join("\n");

export const LINK_USAGE = "Send /link followed by the code from the website. The website shows the full line to copy.";
export const LINKED = (n: number) => `Linked. This chat now follows ${n} of up to 3 accounts.`;
export const LINK_BAD = "That code did not work. Codes are used once and last 10 minutes. Make a new one on the website.";
export const LINK_DOWN = "The service is not answering right now. Try again in a few minutes.";
export const LINK_FULL = "This chat already follows 3 accounts. Send /unlink to clear them.";
export const LINK_DUP = "This account is already linked to this chat.";
export const NO_LINK = "No account is linked to this chat. Use /link to connect an account.";
export const UNLINKED = "Done. This chat is unlinked and will get no more messages.";
export const UNKNOWN = "Unknown command. Send /start to see what this bot does.";
export const STATUS_DOWN = "Status is not available right now. Exits on the website always work.";
