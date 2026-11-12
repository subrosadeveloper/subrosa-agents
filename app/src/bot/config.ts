import { z } from "zod";

export const KEYS = [
  "BOT_TOKEN", "BOT_WEB_ORIGIN", "BOT_GUIDE_URL", "BOT_ENCLAVE_URL", "BOT_ENCLAVE_TOKEN",
  "BOT_STATEMENTS_URL", "BOT_DATABASE_URL", "BOT_POLL_MS", "BOT_DRY_RUN",
] as const;

const opt = z.string().optional().transform((s) => (s && s.trim() ? s.trim() : undefined));
const https = z.string().url().refine((u) => u.startsWith("https://") || /^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(u), "must be https");
export const Schema = z.strictObject({
  BOT_TOKEN: opt,
  BOT_WEB_ORIGIN: https.transform((u) => u.replace(/\/+$/, "")),
  BOT_GUIDE_URL: https,
  BOT_ENCLAVE_URL: opt,
  BOT_ENCLAVE_TOKEN: opt,
  BOT_STATEMENTS_URL: opt,
  BOT_DATABASE_URL: opt,
  BOT_POLL_MS: z.string().regex(/^\d+$/).default("2000").transform(Number),
  BOT_DRY_RUN: z.enum(["0", "1"]).default("0").transform((v) => v === "1"),
});
export type BotEnv = z.output<typeof Schema>;

export function parseBotEnv(env: Record<string, string | undefined>): BotEnv {
  const picked: Record<string, string> = {}, unknown: string[] = [];
  for (const [k, v] of Object.entries(env)) {
    if (!k.startsWith("BOT_") || v === undefined) continue;
    if ((KEYS as readonly string[]).includes(k)) picked[k] = v; else unknown.push(k);
  }
  if (unknown.length) throw new Error(`bot env: unknown keys refused: ${unknown.sort().join(", ")}`);
  const r = Schema.safeParse(picked);
  if (!r.success) throw new Error(`bot env: ${r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const e = r.data;
  if (!e.BOT_DRY_RUN && !(e.BOT_TOKEN && e.BOT_ENCLAVE_URL && e.BOT_ENCLAVE_TOKEN)) throw new Error("bot env: BOT_TOKEN, BOT_ENCLAVE_URL and BOT_ENCLAVE_TOKEN are needed unless BOT_DRY_RUN=1");
  return e;
}
