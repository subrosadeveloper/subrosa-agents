// The usage report (app/scripts/usage/usage_report.sh runs it). Read-only on chain, logs and database; with --md or
// --telegram it saves drafts to local files (nothing is sent). Exit 2 on a stop.
import { processEnv } from "../config";
import { saveDrafts } from "../usage/drafts";
import { errText, run } from "../usage/main";

run(process.argv.slice(2), processEnv()).then(({ lines, drafts }) => {
  const saved = saveDrafts(drafts);
  console.log([...lines, ...(saved.length ? [`Wrote ${saved.join(" and ")} (drafts; nothing sent).`] : [])].join("\n"));
}, (e) => { console.error(`STOP: ${errText(e)}`); process.exit(2); });
