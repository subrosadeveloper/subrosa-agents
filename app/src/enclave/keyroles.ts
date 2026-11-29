// DEV-TIPS keeper hygiene, Backend §4: three separate keys in three separate containers. Each container runs with one
// ENCLAVE_KEY_ROLE (set as a literal in app/compose.yaml, never from the host env) and its sealer refuses to derive the
// other roles' signing roots, so a bug or a compromise in one container cannot sign as another.
//   trading  -> agent-root/v1 (every Hyperliquid agent key), the API and the runner
//   keeper   -> keeper/v1 (W1.5 intent signer)
//   reporter -> reporter/v1 (ReceiptBoard posts, the statements job)
import { KEEPER_PATH, REPORTER_PATH } from "./vault";
import type { Sealer } from "./sealer";

export const KEY_ROLES = ["trading", "keeper", "reporter"] as const;
export type KeyRole = (typeof KEY_ROLES)[number];
export const TRADING_ROOT_PATH = "agent-root/v1";
/** The signing root each role owns. Paths not listed here (sealing keys) stay usable by every role. */
export const ROLE_OF_PATH: Readonly<Record<string, KeyRole>> = { [TRADING_ROOT_PATH]: "trading", [KEEPER_PATH]: "keeper", [REPORTER_PATH]: "reporter" };

export class KeyRoleError extends Error {}

export function keyRole(v: string | undefined, fallback?: KeyRole): KeyRole {
  const r = v ?? fallback;
  if (!r || !(KEY_ROLES as readonly string[]).includes(r)) throw new KeyRoleError(`ENCLAVE_KEY_ROLE must be one of ${KEY_ROLES.join(", ")}`);
  return r as KeyRole;
}

/** Binds a sealer to one role: deriving another role's signing root throws. Returns the same sealer. */
export function bindKeyRole<S extends Sealer>(sealer: S, role: KeyRole): S {
  const inner = sealer.deriveKey.bind(sealer);
  Object.defineProperty(sealer, "deriveKey", { configurable: false, writable: false, value: async (path: string): Promise<Uint8Array> => {
    const owner = ROLE_OF_PATH[path];
    if (owner !== undefined && owner !== role) throw new KeyRoleError(`a ${role} container cannot derive the ${owner} key`);
    return inner(path);
  } });
  return sealer;
}
