// POST with 429 backoff: 250 ms doubling to 8 s (capped), never a tight loop (R12).
export const BACKOFF_START_MS = 250;
export const BACKOFF_MAX_MS = 8000;
export const BACKOFF_MAX_TRIES = 10;

export class HlHttpError extends Error {
  constructor(public status: number, public body: string) { super(`hyperliquid http ${status}: ${body.slice(0, 200)}`); }
}

export async function postJson(
  url: string, body: unknown,
  opts: { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; maxTries?: number } = {},
): Promise<unknown> {
  const f = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const tries = opts.maxTries ?? BACKOFF_MAX_TRIES;
  let wait = BACKOFF_START_MS;
  for (let i = 1; ; i++) {
    const res = await f(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (res.status === 429) {
      if (i >= tries) throw new HlHttpError(429, "rate limited after backoff");
      await sleep(wait);
      wait = Math.min(wait * 2, BACKOFF_MAX_MS);
      continue;
    }
    const text = await res.text();
    if (!res.ok) throw new HlHttpError(res.status, text);
    try { return JSON.parse(text); } catch { throw new HlHttpError(res.status, text); }
  }
}
