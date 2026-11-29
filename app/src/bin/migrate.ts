// Create the Postgres tables the services create at start (statements: epoch_bundles; bot: bot_links), then list the
// tables. Idempotent (CREATE TABLE IF NOT EXISTS), the same SQL the services run. No secret is printed.
//   SUBROSA_DATABASE_URL='postgres://subrosa@/subrosa?host=/var/run/postgresql&port=5434' bun src/bin/migrate.ts
// Password: PGPASSWORD (app/hosting/subrosa-run sets it from the db.password file).
import postgres from "postgres";
import { processEnv } from "../config";
import { SCHEMA } from "../statements/store";
import { BOT_SCHEMA } from "../bot/store";

const url = processEnv().SUBROSA_DATABASE_URL;
if (!url || !/^postgres(ql)?:\/\//.test(url)) {
  console.error("migrate: set SUBROSA_DATABASE_URL to a postgres:// url (no password in it)");
  process.exit(2);
}
const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  await sql.unsafe(SCHEMA);
  await sql.unsafe(BOT_SCHEMA);
  const rows = await sql`select table_name from information_schema.tables where table_schema = 'public' order by table_name`;
  console.log(`migrate: ok, tables: ${rows.map((r) => r.table_name).join(", ")}`);
} finally {
  await sql.end({ timeout: 5 });
}
