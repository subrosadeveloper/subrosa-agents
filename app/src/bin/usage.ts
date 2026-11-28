// The six-line usage report (app/scripts/usage/usage_report.sh runs it). Read-only; exit 2 on a stop.
import { processEnv } from "../config";
import { errText, main } from "../usage/main";

main(process.argv.slice(2), processEnv()).then((l) => { console.log(l.join("\n")); }, (e) => { console.error(`STOP: ${errText(e)}`); process.exit(2); });
