// Holder registration (launch item A, 2026-12-01): POST /v1/holders. Backend §7 seals each master's statement "to the
// holder's X25519 key" and commits it under "accountTag = keccak256(receiptSecret)"; this route is how the reporter
// learns both. One registration serves the daily book and the weekly one (the weekly job keeps only Plus holders,
// weekly.ts weeklyFor).
//
// The request is signed by the MASTER key with the enclave's newcomer scheme (EIP-191 over
// `POST\n/v1/holders\n${sha256(body)}\n${tsMs}`, sdk derive.ts newcomerSignMessage; headers x-subrosa-ts and
// x-subrosa-sig). The body carries public values only: the master address, the account tag (never the receipt
// secret), the statement PUBLIC key, the holder's own label and venue ids. A body with any other field is refused,
// so no key or secret can be sent here.
//
// Checks, cheapest first: body size and headers; |now - ts| <= 60 s; the global bucket; the body schema; the
// signature recovers the master; the master is admitted (seated by the trading enclave); the master's own bucket;
// the replay floor (ts must be above the ts of the record it replaces, kept sealed with the record, so a replay is
// refused across restarts too). The read-check-write runs one request at a time. Errors are generic codes.
// Nothing here touches funds, vaults or exits.
import { createHash } from "node:crypto";
import type { Context } from "hono";
import { getAddress, isAddress, recoverMessageAddress } from "viem";
import { z } from "zod";
import { newcomerSignMessage } from "../../../sdk/src/derive";
import { Bucket } from "../enclave/seats";
import { AGENT_VENUES } from "../enclave/vault";
import { HolderError, type HolderRegistry } from "./holders";
import type { Hex } from "./types";

export const HOLDERS_PATH = "/v1/holders";
export const REGISTER_WINDOW_MS = 60_000;
export const REGISTER_MAX_BODY = 2048;
export interface RegisterLimits { globalPerMin: number; perMasterPerHour: number }
export const DEFAULT_REGISTER_LIMITS: RegisterLimits = { globalPerMin: 120, perMasterPerHour: 6 };

export interface RegisterDeps {
  registry: HolderRegistry;
  /** True when the trading enclave has seated this master (statements/main.ts: its subscription tag file exists). */
  admit: (master: Hex) => Promise<boolean>;
  now?: () => number;
  recover?: (a: { message: string; signature: Hex }) => Promise<string>;
  limits?: RegisterLimits;
}

const Body = z.object({
  master: z.string().refine((s) => isAddress(s, { strict: false }), "address"),
  tag: z.string().regex(/^0x[0-9a-fA-F]{64}$/).refine((s) => !/^0x0{64}$/.test(s)),
  statementPublicKey: z.string().max(128).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  label: z.string().max(64),
  venues: z.array(z.enum(AGENT_VENUES as unknown as [string, ...string[]])).max(AGENT_VENUES.length)
    .refine((v) => new Set(v).size === v.length, "unique"),
}).strict();

const sha256Hex = (s: string): Hex => `0x${createHash("sha256").update(s, "utf8").digest("hex")}`;

export function registerHandler(d: RegisterDeps) {
  const now = d.now ?? Date.now;
  const recover = d.recover ?? ((a: { message: string; signature: Hex }) => recoverMessageAddress(a));
  const lim = d.limits ?? DEFAULT_REGISTER_LIMITS;
  const global = new Bucket(lim.globalPerMin, lim.globalPerMin / 60_000, now());
  const perMaster = new Map<string, Bucket>();
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => { const p = chain.then(fn, fn); chain = p.catch(() => undefined); return p; };
  const no = (c: Context, status: 400 | 401 | 403 | 409 | 429 | 503, error: string) => c.json({ error }, status);

  return async (c: Context) => {
    const t = now();
    const tsH = c.req.header("x-subrosa-ts") ?? "", sig = (c.req.header("x-subrosa-sig") ?? "").toLowerCase();
    if (!/^[1-9]\d{0,15}$/.test(tsH) || !/^0x[0-9a-f]{130}$/.test(sig)) return no(c, 401, "unauthorized");
    const len = Number(c.req.header("content-length") ?? "0");
    if (!Number.isFinite(len) || len > REGISTER_MAX_BODY) return no(c, 400, "bad_request"); // before reading the body
    const raw = await c.req.text();
    if (raw.length > REGISTER_MAX_BODY) return no(c, 400, "bad_request");
    const ts = Number(tsH);
    if (Math.abs(t - ts) > REGISTER_WINDOW_MS) return no(c, 401, "stale_ts");
    if (!global.take(1, t)) return no(c, 429, "rate_limited");
    let parsed: z.infer<typeof Body>;
    try { const r = Body.safeParse(JSON.parse(raw)); if (!r.success) return no(c, 400, "bad_request"); parsed = r.data; } catch { return no(c, 400, "bad_request"); }
    const master = getAddress(parsed.master) as Hex;
    let who = "";
    try { who = await recover({ message: newcomerSignMessage("POST", HOLDERS_PATH, sha256Hex(raw), ts), signature: sig as Hex }); } catch { who = ""; }
    if (who.toLowerCase() !== master.toLowerCase()) return no(c, 401, "bad_signature");
    if (!(await d.admit(master).catch(() => false))) return no(c, 403, "not_seated");
    const key = master.toLowerCase();
    let b = perMaster.get(key);
    if (!b) {
      if (perMaster.size >= 100_000) perMaster.delete(perMaster.keys().next().value as string);
      perMaster.set(key, (b = new Bucket(lim.perMasterPerHour, lim.perMasterPerHour / 3_600_000, t)));
    }
    if (!b.take(1, t)) return no(c, 429, "rate_limited");
    return serial(async () => {
      const cur = await d.registry.get(master);
      if (cur && (cur.at ?? 0) >= ts) return no(c, 409, "replay");
      try {
        await d.registry.register({ masterId: master, label: parsed.label, tag: parsed.tag.toLowerCase() as Hex,
          statementPublicKey: parsed.statementPublicKey, venues: parsed.venues, at: ts });
      } catch (e) {
        if (e instanceof HolderError) return no(c, e.message === "holder list full" ? 503 : 400, e.message === "holder list full" ? "full" : "bad_request");
        throw e;
      }
      return c.json({ ok: true });
    });
  };
}
