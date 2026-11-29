// Statements service: `bun run statements`.
import { EXIT_CONFIG, processEnv, safeConfigSummary } from "../config";
import { loadStatementsConfig, StatementsConfigError } from "../statements/config";
import { start } from "../statements/main";
import { ReporterMismatchError } from "../statements/job";

const env = processEnv();
try { console.error(`statements: config ${safeConfigSummary(loadStatementsConfig(env))}`); } catch { /* start() reports the refusal */ }
start(env, process.argv.slice(2)).then((r) => { if (!r) process.exit(0); }).catch((e) => {
  const refused = e instanceof StatementsConfigError || e instanceof ReporterMismatchError;
  console.error(`refusing to start: ${refused ? e.message : "startup error"}`);
  process.exit(refused ? EXIT_CONFIG : 1); // a startup error (database down) is retried by systemd
});
