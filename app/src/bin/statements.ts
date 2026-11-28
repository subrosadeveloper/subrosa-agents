// Statements service: `bun run statements`.
import { processEnv, safeConfigSummary } from "../config";
import { loadStatementsConfig, StatementsConfigError } from "../statements/config";
import { start } from "../statements/main";
import { ReporterMismatchError } from "../statements/job";

const env = processEnv();
try { console.error(`statements: config ${safeConfigSummary(loadStatementsConfig(env))}`); } catch { /* start() reports the refusal */ }
start(env, process.argv.slice(2)).then((r) => { if (!r) process.exit(0); }).catch((e) => {
  const why = e instanceof StatementsConfigError || e instanceof ReporterMismatchError ? e.message : "startup error";
  console.error(`refusing to start: ${why}`);
  process.exit(1);
});
