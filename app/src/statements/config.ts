// Statements service config. Every STATEMENTS_* key must be known; a refusal names the key. No secret lives in the
// env: the reporter key is derived inside the sealer (todo 09, path reporter/v1), so STATEMENTS_DATA_DIR and
// STATEMENTS_SEALER must be the enclave's own.
import { homedir } from "node:os";
import { parseCorsOrigins } from "../cors";
import { join } from "node:path";
import { z } from "zod";

export class StatementsConfigError extends Error {}

const KNOWN = ["STATEMENTS_RPC_URL", "STATEMENTS_CHAIN_ID", "STATEMENTS_BOOK_ID", "STATEMENTS_BOOK_OPENED", "STATEMENTS_DATA_DIR",
  "STATEMENTS_SEALER", "STATEMENTS_DATABASE_URL", "STATEMENTS_PORT", "STATEMENTS_HOST", "STATEMENTS_NET", "STATEMENTS_HL_DEX",
  "STATEMENTS_VENUE_READS", "STATEMENTS_DEPLOYMENTS_DIR", "STATEMENTS_API_URL", "STATEMENTS_CORS_ORIGINS", "STATEMENTS_WEEKLY_BOOK_ID", "STATEMENTS_WEEKLY_BOOK_OPENED"] as const;

const Schema = z.object({
  STATEMENTS_RPC_URL: z.string().url(),
  STATEMENTS_CHAIN_ID: z.coerce.number().int().positive(),
  STATEMENTS_BOOK_ID: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "must be a bytes32 book id"),
  STATEMENTS_BOOK_OPENED: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be the UTC day the book opened, YYYY-MM-DD"),
  STATEMENTS_DATA_DIR: z.string().min(1).transform((s) => (s.startsWith("~/") ? join(homedir(), s.slice(2)) : s)),
  STATEMENTS_SEALER: z.enum(["dstack", "dev"]),
  STATEMENTS_DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, "must be a postgres:// url"),
  STATEMENTS_PORT: z.coerce.number().int().min(1).max(65535).default(8790),
  STATEMENTS_HOST: z.string().default("127.0.0.1"),
  STATEMENTS_NET: z.enum(["testnet", "mainnet"]).default("testnet"),
  STATEMENTS_HL_DEX: z.string().default("xyz"),
  STATEMENTS_VENUE_READS: z.enum(["on", "off"]).default("on"),
  STATEMENTS_DEPLOYMENTS_DIR: z.string().optional(),
  STATEMENTS_API_URL: z.string().optional(),
  STATEMENTS_CORS_ORIGINS: z.string().optional().transform((s, ctx) => { try { return parseCorsOrigins(s); } catch (e) { ctx.addIssue({ code: "custom", message: (e as Error).message }); return z.NEVER; } }),
  /** The Plus weekly attestation's own ReceiptBoard book (owner step: openBook with the reporter). Unset = off. */
  STATEMENTS_WEEKLY_BOOK_ID: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "must be a bytes32 book id").optional(),
  STATEMENTS_WEEKLY_BOOK_OPENED: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be the UTC day the weekly book opened, YYYY-MM-DD").optional(),
  NODE_ENV: z.string().optional(),
});
export type StatementsConfig = z.infer<typeof Schema>;

export function loadStatementsConfig(raw: Record<string, string | undefined>): StatementsConfig {
  const env = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== ""));
  for (const k of Object.keys(env)) if (k.startsWith("STATEMENTS_") && !(KNOWN as readonly string[]).includes(k)) throw new StatementsConfigError(`unknown env key ${k}`);
  const r = Schema.safeParse(env);
  if (!r.success) { const i = r.error.issues[0]; throw new StatementsConfigError(`bad config ${i.path.join(".") || "(root)"}: ${i.message}`); }
  const c = r.data;
  if (c.NODE_ENV === "production" && c.STATEMENTS_SEALER === "dev") throw new StatementsConfigError("STATEMENTS_SEALER=dev refused with NODE_ENV=production");
  if (!c.STATEMENTS_WEEKLY_BOOK_ID !== !c.STATEMENTS_WEEKLY_BOOK_OPENED) throw new StatementsConfigError("STATEMENTS_WEEKLY_BOOK_ID and STATEMENTS_WEEKLY_BOOK_OPENED go together");
  if (c.STATEMENTS_WEEKLY_BOOK_ID && c.STATEMENTS_WEEKLY_BOOK_ID.toLowerCase() === c.STATEMENTS_BOOK_ID.toLowerCase()) throw new StatementsConfigError("STATEMENTS_WEEKLY_BOOK_ID must be its own book, not the daily one");
  if (c.STATEMENTS_VENUE_READS === "off" && c.STATEMENTS_CHAIN_ID !== 31337) throw new StatementsConfigError("STATEMENTS_VENUE_READS=off is for a local anvil only");
  return c;
}
