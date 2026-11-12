// POST with 429 backoff: 250 ms doubling to 8 s (capped), never a tight loop (R12).
export const BACKOFF_START_MS = 250;
export const BACKOFF_MAX_MS = 8000;
export const BACKOFF_MAX_TRIES = 10;
/** Total backoff one request may spend: below the runner's 10 s io timeout, so an attempt ends before it is abandoned. */
export const BACKOFF_MAX_WAIT_MS = 8000;

export class HlHttpError extends Error {
  constructor(public status: number, public body: string) { super(`hyperliquid http ${status}: ${body.slice(0, 200)}`); }
}

export async function postJson(
  url: string, body: unknown,
  opts: { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; maxTries?: number; maxWaitMs?: number; signal?: AbortSignal;
    /** RC10: shared budget. Called before every try; a 429 pauses the shared budget instead of sleeping alone. */
    acquire?: () => Promise<void>; onRateLimited?: (ms: number) => void } = {},
): Promise<unknown> {
  const f = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const tries = opts.maxTries ?? BACKOFF_MAX_TRIES;
  const maxWait = opts.maxWaitMs ?? Infinity;
  let wait = BACKOFF_START_MS, waited = 0;
  for (let i = 1; ; i++) {
    // an abandoned attempt (the caller timed out and moved on) never posts again
    if (opts.signal?.aborted) throw new HlHttpError(0, "aborted");
    if (opts.acquire) await opts.acquire();
    if (opts.signal?.aborted) throw new HlHttpError(0, "aborted");
    const res = await f(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: opts.signal });
    if (res.status === 429) {
      if (i >= tries || waited + wait > maxWait) throw new HlHttpError(429, "rate limited after backoff");
      if (opts.onRateLimited) opts.onRateLimited(wait); else await sleep(wait);
      waited += wait;
      wait = Math.min(wait * 2, BACKOFF_MAX_MS);
      continue;
    }
    const text = await res.text();
    if (!res.ok) throw new HlHttpError(res.status, text);
    try { return JSON.parse(text); } catch { throw new HlHttpError(res.status, text); }
  }
}
