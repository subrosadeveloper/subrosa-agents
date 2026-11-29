// The one place the services read the process environment. Every process starts in src/bin/, which passes
// processEnv() to its service's zod schema; a bad value stops the process before it serves or sends anything.
//   enclave     src/enclave/config.ts     loadConfig            NET, ENCLAVE_*, PRICES_*, NODE_ENV
//   statements  src/statements/config.ts  loadStatementsConfig  STATEMENTS_*, NODE_ENV
//   relayer     src/relayer/env.ts        parseEnv              RELAYER_*, CHAIN_ID, MAX_FEE_GWEI, OPS_ALERT_URL
//   bot         src/bot/config.ts         parseBotEnv           BOT_*
//   mcp         src/mcp/config.ts         loadConfig            MCP_* (refuses any key, keystore or password variable)
//   usage       src/usage/main.ts         main                  USAGE_* (an operator report, run by app/scripts/usage)
//   sealers     this file                 sealerEnv             DSTACK_SIMULATOR_ENDPOINT, NODE_ENV
//   migrate     src/bin/migrate.ts        (top level)           SUBROSA_DATABASE_URL (an operator one-shot)
// safeConfigSummary() turns a parsed config into one log line with every secret reduced to "set".
import { z } from "zod";
// This module imports nothing from the services (the sealers import it, and the services import the sealers).

export type RawEnv = Record<string, string | undefined>;

/** The process environment. Nothing else in src/ reads process.env. */
export function processEnv(): RawEnv {
  return process.env;
}

const blankIsUnset = (v: unknown) => (v === "" ? undefined : v);

export const SealerSchema = z.object({
  DSTACK_SIMULATOR_ENDPOINT: z.preprocess(blankIsUnset, z.string().default("/var/run/dstack.sock")),
  NODE_ENV: z.string().optional(),
});
export type SealerEnv = z.output<typeof SealerSchema>;

/** Read at call time, not at import, so a test can change the environment between two sealers. */
export function sealerEnv(raw: RawEnv = processEnv()): SealerEnv {
  return SealerSchema.parse({ DSTACK_SIMULATOR_ENDPOINT: raw.DSTACK_SIMULATOR_ENDPOINT, NODE_ENV: raw.NODE_ENV });
}

const SECRET = /(TOKEN|KEY|PASSWORD|SECRET|KEYSTORE|SHA256|DATABASE_URL|RPC_URL|ALERT_URL)/;

/** One log line: plain values for ports, hosts, modes and lists; "set" for anything that could carry a secret. */
export function safeConfigSummary(cfg: object): string {
  const out: string[] = [];
  for (const [k, v] of Object.entries(cfg).sort(([a], [b]) => a.localeCompare(b))) {
    if (v === undefined || v === null || v === "") continue;
    if (SECRET.test(k)) { out.push(`${k}=set`); continue; }
    const s = Array.isArray(v) ? v.map(String).join(",") : typeof v === "object" ? "set" : String(v);
    out.push(`${k}=${s.length > 60 ? `${s.slice(0, 57)}...` : s}`);
  }
  return out.join(" ");
}

/** Exit status for a refused configuration (BSD EX_CONFIG). systemd units stay stopped on it
 * (RestartPreventExitStatus=78); any other exit, a crash included (bun exits 1), restarts the service. */
export const EXIT_CONFIG = 78;
