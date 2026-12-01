// D84: the edge secret. The Phala gateway URLs are public, so a caller can reach the CVM ports without passing the box
// Caddy and forge CF-IPCountry or X-Forwarded-For. The box Caddy adds `x-subrosa-edge: <secret>` on the enclave and
// statements upstreams only (app/hosting/api.Caddyfile); the service holds only the sha256 of the secret (same
// pattern as the operator token hashes) and trusts the client headers only when the header's sha256 matches, in
// constant time. The secret itself never reaches the CVM env, a log or an answer.
import { createHash, timingSafeEqual } from "node:crypto";

export const EDGE_HEADER = "x-subrosa-edge";

/** A request check for one sha256 hex. Unset hash (dev, fork, testnet without the key) = no check (undefined); the
 *  mainnet boot refuses an unset hash (enclave/config.ts). */
export function edgeCheck(sha256Hex: string | undefined): ((req: Request) => boolean) | undefined {
  if (!sha256Hex) return undefined;
  if (!/^[0-9a-f]{64}$/.test(sha256Hex)) throw new Error("edge secret hash must be 64 lowercase hex chars");
  const want = Buffer.from(sha256Hex, "hex");
  return (req: Request) => {
    const got = req.headers.get(EDGE_HEADER);
    if (!got) return false;
    return timingSafeEqual(createHash("sha256").update(got, "utf8").digest(), want);
  };
}
