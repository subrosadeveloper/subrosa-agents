// Start-up config (R12) and the mainnet guard (R11). Every ENCLAVE_* key must be known; venue ids and job names are
// checked; a refusal names the offending key or value. No secret ever lives in the env: operator and bot tokens are
// given as sha256 hashes and sealed on first boot.
import { existsSync, readFileSync } from "node:fs";
import { parseCorsOrigins } from "../cors";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { AGENT_VENUES, type AgentVenue } from "./vault";
import { HL_VENUE_DEX, type HlVenue } from "../../../sdk/src/policy";

export const JOBS = ["api", "runner"] as const;
export type Job = (typeof JOBS)[number];

const KNOWN = [
  "ENCLAVE_PORT", "ENCLAVE_HOST", "ENCLAVE_DATA_DIR", "ENCLAVE_SEALER", "ENCLAVE_VENUES", "ENCLAVE_JOBS", "ENCLAVE_MAINNET_PROOFS", "ENCLAVE_MAINNET_PROOFS_JSON",
  "ENCLAVE_OPERATOR_TOKEN_SHA256", "ENCLAVE_BOT_TOKEN_SHA256", "ENCLAVE_TICK_MS", "ENCLAVE_SEATS_MAX", "ENCLAVE_VERSION", "ENCLAVE_HL_DEXES", "ENCLAVE_CORS_ORIGINS", "ENCLAVE_KEY_ROLE",
  "ENCLAVE_EDGE_SECRET_SHA256",
] as const;

export class ConfigError extends Error {}

const W1_DEXES: readonly string[] = Object.values(HL_VENUE_DEX);
/** "core,xyz,mkts" -> ["", "xyz", "mkts"]. Refuses an unknown, malformed, empty or repeated name. */
export function parseHlDexes(s: string): string[] {
  const names = s.split(",").map((x) => x.trim());
  if (!names.length || names.some((x) => !x)) throw new Error("empty dex name (the main dex is written core)");
  const out = names.map((x) => (x === "core" ? "" : x));
  for (const [i, d] of out.entries()) {
    if (!/^[a-z0-9]{0,8}$/.test(d) || !W1_DEXES.includes(d)) throw new Error(`unknown Hyperliquid dex "${names[i]}"`);
  }
  if (new Set(out).size !== out.length) throw new Error("a dex is named twice");
  return out;
}

const hash = z.string().regex(/^[0-9a-f]{64}$/, "must be 64 lowercase hex chars (sha256 of the token)");
const list = <T extends string>(allowed: readonly T[], what: string) => z.string().transform((s, ctx) => {
  const out = s.split(",").map((x) => x.trim()).filter(Boolean);
  for (const x of out) if (!allowed.includes(x as T)) { ctx.addIssue({ code: "custom", message: `unknown ${what} "${x}"` }); return z.NEVER; }
  if (!out.length) { ctx.addIssue({ code: "custom", message: `no ${what}` }); return z.NEVER; }
  return out as T[];
});

const Schema = z.object({
  NET: z.enum(["testnet", "mainnet"]),
  ENCLAVE_PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  ENCLAVE_HOST: z.string().default("127.0.0.1"),
  ENCLAVE_DATA_DIR: z.string().min(1).transform((s) => (s.startsWith("~/") ? join(homedir(), s.slice(2)) : s)),
  ENCLAVE_SEALER: z.enum(["dstack", "dev"]),
  ENCLAVE_VENUES: list(AGENT_VENUES, "venue id"),
  ENCLAVE_JOBS: list(JOBS, "job name").default(["api", "runner"]),
  ENCLAVE_MAINNET_PROOFS: z.string().optional(),
  /** The same flags inline (sealed by the Phala encrypted env): nothing can place a file inside the CVM. */
  ENCLAVE_MAINNET_PROOFS_JSON: z.string().max(4096).optional(),
  ENCLAVE_OPERATOR_TOKEN_SHA256: hash.optional(),
  ENCLAVE_BOT_TOKEN_SHA256: hash.optional(),
  // D84: sha256 hex of the edge secret the box Caddy sends as x-subrosa-edge (src/edge.ts). Only a request carrying it
  // may assert CF-IPCountry or X-Forwarded-For; required on mainnet (the gateway URLs are public).
  ENCLAVE_EDGE_SECRET_SHA256: z.string().regex(/^[0-9a-f]{64}$/, "must be 64 lowercase hex chars (sha256 of the edge secret)").optional(),
  ENCLAVE_TICK_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
  // D37: seat capacity N_MAX, an operator setting (no new image to change it); alert lines at 80% and on refusals
  ENCLAVE_SEATS_MAX: z.coerce.number().int().min(1).max(1_000_000).default(10_000),
  ENCLAVE_VERSION: z.string().default("0.1.0"),
  // the Hyperliquid dexes the enclave may trade on, by NAME (never by deployer): `core` is the main dex ""; every
  // other name must be one a W1 venue uses (HL_VENUE_DEX). A venue whose dex is not listed is refused at boot.
  ENCLAVE_HL_DEXES: z.string().default("core,xyz,mkts").transform((s, ctx) => {
    try { return parseHlDexes(s); } catch (e) { ctx.addIssue({ code: "custom", message: (e as Error).message }); return z.NEVER; }
  }),
  // todo 29 gap 6: exact web origins allowed to call the API from a browser (comma list; never *)
  ENCLAVE_CORS_ORIGINS: z.string().optional().transform((s, ctx) => { try { return parseCorsOrigins(s); } catch (e) { ctx.addIssue({ code: "custom", message: (e as Error).message }); return z.NEVER; } }),
  NODE_ENV: z.string().optional(),
  // shared with the relayer and region service: the proxies allowed to name the client (rate limits, region gate)
  REGION_MODE: z.enum(["header", "db"]).default("header"),
  REGION_TRUSTED_PROXIES: z.string().default("").transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean)),
  REGION_COUNTRY_HEADER: z.string().optional(),
  REGION_DBIP_CSV: z.string().optional(),
  REGION_CLOSED: z.enum(["1"]).optional(),
});
export type EnclaveConfig = z.infer<typeof Schema>;

export function loadConfig(raw: Record<string, string | undefined>): EnclaveConfig {
  // compose passes unset optional keys as "": treat them as absent
  const env = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== ""));
  for (const k of Object.keys(env)) {
    if (k.startsWith("ENCLAVE_") && !(KNOWN as readonly string[]).includes(k)) throw new ConfigError(`unknown env key ${k}`);
  }
  const r = Schema.safeParse(env);
  if (!r.success) {
    const i = r.error.issues[0];
    throw new ConfigError(`bad config ${i.path.join(".") || "(root)"}: ${i.message}`);
  }
  const c = r.data;
  if (c.NODE_ENV === "production" && c.ENCLAVE_SEALER === "dev") throw new ConfigError("ENCLAVE_SEALER=dev refused with NODE_ENV=production");
  for (const v of c.ENCLAVE_VENUES) {
    const d = HL_VENUE_DEX[v as HlVenue];
    if (d !== undefined && !c.ENCLAVE_HL_DEXES.includes(d)) throw new ConfigError(`venue ${v} trades on dex "${d || "core"}", which ENCLAVE_HL_DEXES does not allow`);
  }
  if (c.NET === "mainnet" && !c.ENCLAVE_EDGE_SECRET_SHA256) throw new ConfigError("NET=mainnet needs ENCLAVE_EDGE_SECRET_SHA256 (D84: without it anyone reaching the gateway URL could assert a country)");
  if (c.NET === "mainnet") mainnetGuard(c.ENCLAVE_VENUES, c.ENCLAVE_MAINNET_PROOFS, c.ENCLAVE_MAINNET_PROOFS_JSON);
  return c;
}

/** r2-enclave-03: the API job refuses to boot with a region gate that can never allow anyone (a silent 403 for every
 *  user), unless REGION_CLOSED=1 says so on purpose. Exits never pass through this gate. */
export function regionCanOpen(c: EnclaveConfig): void {
  if (!c.ENCLAVE_JOBS.includes("api") || c.REGION_CLOSED === "1") return;
  if (c.REGION_MODE === "header" && !c.REGION_TRUSTED_PROXIES.length) throw new ConfigError("region gate closed to everyone: REGION_MODE=header needs REGION_TRUSTED_PROXIES (or set REGION_CLOSED=1)");
  if (c.REGION_MODE === "db" && !c.REGION_DBIP_CSV) throw new ConfigError("region gate closed to everyone: REGION_MODE=db needs REGION_DBIP_CSV (or set REGION_CLOSED=1)");
}

/**
 * R11: mainnet starts only when every enabled venue's agent-cannot-withdraw proof (07 R11, 08 R11) is recorded as
 * VERIFIED in the integrator's flags: {"hl-tradexyz": "VERIFIED", "hl-kinetiq": "VERIFIED", ...}. The flags come from
 * exactly one of ENCLAVE_MAINNET_PROOFS (a file path) or ENCLAVE_MAINNET_PROOFS_JSON (the same JSON inline, sealed by
 * the Phala encrypted env, since nothing can place a file inside the CVM). Strict: a JSON object, known venue ids
 * only, every value exactly "VERIFIED".
 */
export function mainnetGuard(venues: AgentVenue[], file: string | undefined, inline?: string): void {
  if (file && inline) throw new ConfigError("mainnet refused: set ENCLAVE_MAINNET_PROOFS or ENCLAVE_MAINNET_PROOFS_JSON, not both");
  if (!file && !inline) throw new ConfigError("NET=mainnet needs ENCLAVE_MAINNET_PROOFS_JSON or ENCLAVE_MAINNET_PROOFS (agent-cannot-withdraw flags)");
  let text: string;
  if (inline) text = inline;
  else {
    if (!existsSync(file!)) throw new ConfigError(`mainnet proofs file not found: ENCLAVE_MAINNET_PROOFS`);
    text = readFileSync(file!, "utf8");
  }
  let flags: unknown;
  try { flags = JSON.parse(text); } catch { throw new ConfigError("mainnet proofs file is not JSON"); }
  if (!flags || typeof flags !== "object" || Array.isArray(flags)) throw new ConfigError("mainnet proofs must be a JSON object of venue id to \"VERIFIED\"");
  const known = AGENT_VENUES as readonly string[];
  for (const [k, v] of Object.entries(flags)) {
    if (!known.includes(k)) throw new ConfigError("mainnet proofs name an unknown venue id");
    if (v !== "VERIFIED") throw new ConfigError(`mainnet refused: venue ${k} has no VERIFIED agent-cannot-withdraw proof`);
  }
  const f = flags as Record<string, unknown>;
  for (const v of venues) if (f[v] !== "VERIFIED") throw new ConfigError(`mainnet refused: venue ${v} has no VERIFIED agent-cannot-withdraw proof`);
}
