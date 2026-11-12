// HTTP for Arcus: 429 backs off (Retry-After / retryAfterMs, else 250 ms doubling to 8 s); nothing else is retried.
// Non-2xx responses are returned, not thrown, so the adapter maps them to stable codes (R5: a 403 is never retried).
export const BACKOFF_START_MS = 250;
export const BACKOFF_MAX_MS = 8000;
export const BACKOFF_MAX_TRIES = 8;

export interface ArcusResponse { status: number; json: any; text: string }

export async function arcusFetch(url: string, init: { method: string; headers?: Record<string, string>; body?: string },
  opts: { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; maxTries?: number } = {}): Promise<ArcusResponse> {
  const f = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const tries = opts.maxTries ?? BACKOFF_MAX_TRIES;
  let wait = BACKOFF_START_MS;
  for (let i = 1; ; i++) {
    const res = await f(url, { method: init.method, headers: { "content-type": "application/json", ...(init.headers ?? {}) }, body: init.body });
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (res.status === 429 && i < tries) {
      const hinted = Number(json?.retryAfterMs ?? Number(res.headers?.get?.("retry-after") ?? NaN) * 1000);
      await sleep(Math.min(Number.isFinite(hinted) && hinted > 0 ? hinted : wait, BACKOFF_MAX_MS));
      wait = Math.min(wait * 2, BACKOFF_MAX_MS);
      continue;
    }
    return { status: res.status, json, text };
  }
}

/** Stable codes for Arcus refusals (docs read 2026-11-11). */
export function mapArcusError(r: ArcusResponse): string {
  const body = r.json ?? {};
  const s = `${body.error ?? ""} ${body.code ?? ""} ${body.errorType ?? ""} ${body.rejectionReason ?? ""} ${body.reason ?? ""} ${r.text}`;
  if (/GEO_RESTRICTED/.test(s)) return "geo_restricted";
  if (r.status === 403) return "scope_mismatch"; // address or accountIndex does not match the key's scope
  if (r.status === 401) return /expired/i.test(s) ? "key_expired" : "auth_failed";
  if (r.status === 409) return "replay";
  if (r.status === 429) return "rate_limited";
  if (r.status === 503 || /market (is )?(closed|offline)|OFFLINE|halted|trading (is )?(disabled|paused)/i.test(s)) return "venue_closed";
  if (r.status === 404 && /no activity/i.test(s)) return "account_empty";
  if (/REDUCE_ONLY_WOULD_INCREASE|\bReduceOnly\b/.test(s)) return "reduce_only_would_increase";
  if (/UNDERCOLLATERALIZED|insufficient/i.test(s)) return "insufficient_margin";
  if (/\bTick\b|not a multiple of tick/i.test(s)) return "tick";
  if (/OrderSizeTooLarge/.test(s)) return "size_too_large";
  if (/OracleDeviation|SlippageTolerance/.test(s)) return "price_band";
  if (/IOC_CANCELED|COULD_NOT_FILL|FOK_FAILED/.test(s)) return "no_fill";
  if (/POST_ONLY_WOULD_CROSS/.test(s)) return "post_only_would_cross";
  if (/DUPLICATE_CLIENT_ID/.test(s)) return "duplicate_client_id";
  if (r.status >= 500) return "venue_error";
  return "rejected";
}
