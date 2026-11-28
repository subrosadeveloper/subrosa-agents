// Paced, keyless HTTP for the price feed. Read-only calls only: an info POST, a public GET, an eth_call.
// Pacing per the hyperliquid skill: at least `paceMs` between calls to one host; on 429 or 5xx wait 1 s, double,
// cap 30 s, give up after 8 tries or once the next wait would pass the per-call budget (RC15: 20 s, below the 60 s
// quote age, so a throttled host never holds a round for minutes). Every attempt has its own timeout (5 s) covering the
// headers and the whole body: a hung socket or a stalled body is aborted, never left to block its host. Any other non-2xx is an error.
import { PRIO_READ, infoWeight, type HlBudget } from "../venues/hyperliquid/budget";

export class PriceHttpError extends Error { constructor(readonly status: number, msg: string) { super(msg); } }

export interface Pacer { call(url: string, init?: RequestInit): Promise<unknown> }

/** P-H-04: with `hl`, every Hyperliquid info POST first takes its weight from the shared IP budget the venue adapters
 *  use (read priority, `key` as its fairness unit), and a 429 pauses that whole budget. The wait for weight is bounded
 *  by the per-call budget, so a busy bucket never holds a round past it. */
export function makePacer(o: { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; paceMs?: number; maxTries?: number; now?: () => number;
  timeoutMs?: number; budgetMs?: number; hl?: { budget: HlBudget; key: string } } = {}): Pacer {
  const f = o.fetch ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pace = o.paceMs ?? 250, tries = o.maxTries ?? 8, timeoutMs = o.timeoutMs ?? 5_000, budget = o.budgetMs ?? 20_000;
  /** One attempt, headers AND body, aborted after timeoutMs whatever the fetch or the body stream does
   *  (r2-r2_prices-01: a 200 whose body stalls is cut off like a hung socket). Retryable statuses skip the body. */
  type Got = { retry: true; status: number } | { retry: false; body: unknown };
  const attempt = (url: string, init?: RequestInit): Promise<Got> => {
    const ac = new AbortController();
    let t: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, rej) => {
      t = setTimeout(() => { ac.abort(); rej(new PriceHttpError(0, `timeout after ${timeoutMs} ms`)); }, timeoutMs);
    });
    const work = (async (): Promise<Got> => {
      const res = await f(url, { ...init, signal: ac.signal });
      if (res.status === 429 || res.status >= 500) { void res.body?.cancel().catch(() => {}); return { retry: true, status: res.status }; }
      if (!res.ok) { void res.body?.cancel().catch(() => {}); throw new PriceHttpError(res.status, `http ${res.status}`); }
      return { retry: false, body: await res.json() };
    })();
    work.catch(() => {}); // a late rejection after the timeout won is already handled
    return Promise.race([work, timeout]).finally(() => { clearTimeout(t); ac.abort(); });
  };
  const tail = new Map<string, Promise<void>>(); // host -> previous call finished + pace gap
  return {
    async call(url, init) {
      const host = new URL(url).host;
      const prev = tail.get(host) ?? Promise.resolve();
      let release!: () => void;
      tail.set(host, new Promise<void>((r) => (release = r)));
      await prev;
      try {
        let wait = 1_000, waited = 0;
        const weight = o.hl && /\/info$/.test(new URL(url).pathname) ? infoWeight(infoType(init?.body)) : 0;
        for (let i = 1; ; i++) {
          if (weight) {
            try { await o.hl!.budget.acquire(weight, PRIO_READ, o.hl!.key, AbortSignal.timeout(Math.max(1, budget - waited))); }
            catch { throw new PriceHttpError(0, `no Hyperliquid budget within ${budget} ms`); }
          }
          const got = await attempt(url, init);
          if (got.retry && got.status === 429 && weight) o.hl!.budget.penalize(wait);
          if (got.retry) {
            if (i >= tries) throw new PriceHttpError(got.status, `gave up after ${tries} tries`);
            if (waited + wait > budget) throw new PriceHttpError(got.status, `gave up within the ${budget} ms budget`);
            await sleep(wait); waited += wait; wait = Math.min(wait * 2, 30_000); continue;
          }
          return got.body;
        }
      } finally {
        sleep(pace).then(release, release);
      }
    },
  };
}

function infoType(body: unknown): unknown {
  if (typeof body !== "string") return undefined;
  try { return (JSON.parse(body) as { type?: unknown } | null)?.type; } catch { return undefined; }
}
