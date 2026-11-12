// Telegram link line. The salt is made in the browser, used once to compute the tag, and dropped. Nothing here
// writes to storage, a URL or the network; only the one-time code comes from the enclave.
import { sha256 } from "@noble/hashes/sha2.js";

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const ADDR = /^0x[0-9a-fA-F]{40}$/;

export const isAddress = (a: string): boolean => ADDR.test(a);

/** 16 random bytes from the browser. Never stored, never sent. */
export function newSalt(): Uint8Array { return globalThis.crypto.getRandomValues(new Uint8Array(16)); }

/** tag = sha256(salt || strategy account (master) address), the address as its 20 raw bytes; lowercase hex, 64 characters. */
export function linkTag(salt: Uint8Array, masterAddress: string): string {
  if (!ADDR.test(masterAddress)) throw new Error("That is not an address.");
  const a = masterAddress.slice(2), bytes = new Uint8Array(20);
  for (let i = 0; i < 20; i++) bytes[i] = parseInt(a.slice(2 * i, 2 * i + 2), 16);
  const input = new Uint8Array(salt.length + 20);
  input.set(salt, 0); input.set(bytes, salt.length);
  return hex(sha256(input));
}

export const linkLine = (code: string, tag: string): string => `/link ${code} ${tag}`;

/** The bot's public name from config (VITE_BOT_NAME), without the @; null when not set or malformed. */
export function botName(): string | null {
  const v = (import.meta.env as Record<string, unknown>).VITE_BOT_NAME;
  return typeof v === "string" && /^@?[A-Za-z][A-Za-z0-9_]{4,31}$/.test(v) ? v.replace(/^@/, "") : null;
}
