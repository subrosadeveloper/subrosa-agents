// Spec B§10 region gate (restored by D77): "Unknown location = closed." The region service (app/src/region) answers
// GET /v1/region with {allowed, listVersion}; the enclave (agents, mandate) and the relayer (open) refuse with 403
// {allowed:false}. This module asks the service before agent setup and deposits, and words a refusal plainly. It never
// touches an exit, a revoke or a statement: those routes are never region-gated (app/src/region assertNotExitRoute).
/** The site footer's region line (site/src/data/mocks/home.ts disclaimer) as a refusal. Under 200 characters, so
 *  errorText shows it whole. */
export const REGION_REFUSAL = "Subrosa is not offered where you are. It is not offered in the US, Canada, UK, Switzerland, UAE, Singapore or sanctioned regions. Exit, statements and status still work.";

export type RegionAnswer = "open" | "closed" | "unknown";

/** True for the region gate's refusal body: HTTP 403 with {allowed:false}. */
export const isRegionRefusal = (status: number, body: unknown): boolean =>
  status === 403 && typeof body === "object" && body !== null && (body as { allowed?: unknown }).allowed === false;

/** The region service base URL (VITE_REGION_URL), read by its full static name; "" when the build has none. */
export function regionUrl(): string {
  const v = String(import.meta.env.VITE_REGION_URL ?? "").trim();
  try { const u = new URL(v); return u.protocol === "https:" || u.protocol === "http:" ? v.replace(/\/+$/, "") : ""; } catch { return ""; }
}

const READ_MS = 5_000;
/** Asks the region service. "unknown" when the build has no region URL or the service does not answer: the enclave
 *  and relayer still refuse a closed region themselves, and the refusal is then worded with REGION_REFUSAL. */
export async function checkRegion(): Promise<RegionAnswer> {
  const base = regionUrl();
  if (!base) return "unknown";
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), READ_MS);
  try {
    const r = await fetch(`${base}/v1/region`, { credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", signal: ac.signal });
    const j = (await r.json().catch(() => null)) as { allowed?: unknown } | null;
    if (j?.allowed === true) return "open";
    if (j?.allowed === false) return "closed";
    return "unknown";
  } catch { return "unknown"; } finally { clearTimeout(t); }
}
