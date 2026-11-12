// Paced, keyless HTTP for the price feed. Read-only calls only: an info POST, a public GET, an eth_call.
// Pacing per the hyperliquid skill: at least `paceMs` between calls to one host; on 429 or 5xx wait 1 s, double,
// cap 30 s, give up after 8 tries or once the next wait would pass the per-call budget (RC15: 20 s, below the 60 s
// quote age, so a throttled host never holds a round for minutes). Every attempt has its own timeout (5 s): a hung
// socket is aborted, never left to block its host. Any other non-2xx is an error.
export class PriceHttpError extends Error { constructor(readonly status: number, msg: string) { super(msg); } }

export interface Pacer { call(url: string, init?: RequestInit): Promise<unknown> }

export function makePacer(o: { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; paceMs?: number; maxTries?: number; now?: () => number;
  timeoutMs?: number; budgetMs?: number } = {}): Pacer {
  const f = o.fetch ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pace = o.paceMs ?? 250, tries = o.maxTries ?? 8, timeoutMs = o.timeoutMs ?? 5_000, budget = o.budgetMs ?? 20_000;
  /** One attempt, aborted after timeoutMs whatever the fetch does. */
  const attempt = (url: string, init?: RequestInit): Promise<Response> => {
    const ac = new AbortController();
    let t: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, rej) => {
      t = setTimeout(() => { ac.abort(); rej(new PriceHttpError(0, `timeout after ${timeoutMs} ms`)); }, timeoutMs);
    });
    return Promise.race([f(url, { ...init, signal: ac.signal }), timeout]).finally(() => clearTimeout(t));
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
        for (let i = 1; ; i++) {
          const res = await attempt(url, init);
          if (res.status === 429 || res.status >= 500) {
            if (i >= tries) throw new PriceHttpError(res.status, `gave up after ${tries} tries`);
            if (waited + wait > budget) throw new PriceHttpError(res.status, `gave up within the ${budget} ms budget`);
            await sleep(wait); waited += wait; wait = Math.min(wait * 2, 30_000); continue;
          }
          if (!res.ok) throw new PriceHttpError(res.status, `http ${res.status}`);
          return await res.json();
        }
      } finally {
        sleep(pace).then(release, release);
      }
    },
  };
}
