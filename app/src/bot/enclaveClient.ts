// Talks to the enclave's bot routes with the bot's own bearer token. No wallet, no signature, no master address.
import type { EnclaveClient, LinkStatus } from "./types";

export function httpEnclave(base: string, token: string, f: typeof fetch = fetch): EnclaveClient {
  const h = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const url = (p: string) => base.replace(/\/+$/, "") + p;
  return {
    async redeem(code) {
      try {
        const r = await f(url("/v1/links/redeem"), { method: "POST", headers: h, body: JSON.stringify({ code }) });
        if (r.status === 400) return { ok: false, reason: "bad_code" };
        if (!r.ok) return { ok: false, reason: "down" };
        const j = (await r.json()) as { linkId?: string };
        return j.linkId ? { ok: true, linkId: j.linkId } : { ok: false, reason: "down" };
      } catch { return { ok: false, reason: "down" }; }
    },
    async status(linkId) {
      const r = await f(url(`/v1/links/${encodeURIComponent(linkId)}/status`), { headers: h });
      return r.ok ? ((await r.json()) as LinkStatus) : null;
    },
    async unlink(linkId) {
      const r = await f(url(`/v1/links/${encodeURIComponent(linkId)}`), { method: "DELETE", headers: h });
      return r.ok;
    },
  };
}
