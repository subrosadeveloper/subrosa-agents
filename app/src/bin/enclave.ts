// Enclave service: `bun run enclave` (the image entry point). Config is validated before anything else (R11, R12).
import { processEnv, safeConfigSummary } from "../config";
import { ConfigError, loadConfig } from "../enclave/config";
import { start } from "../enclave/main";
import { OldLayoutError } from "../enclave/seats";

const env = processEnv();
try { console.error(`enclave: config ${safeConfigSummary(loadConfig(env))}`); } catch { /* start() reports the refusal */ }
start(env).catch((e) => {
  console.error(e instanceof ConfigError || e instanceof OldLayoutError ? `refusing to start: ${e.message}` : "refusing to start: startup error");
  process.exit(1);
});
