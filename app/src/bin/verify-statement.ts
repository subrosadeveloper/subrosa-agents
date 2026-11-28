// `bun run verify-statement <args>`: checks a published statement against the chain. Exit 0 ok, 1 mismatch, 2 error.
import { processEnv } from "../config";
import { cli } from "../statements/verify";

cli(process.argv.slice(2), processEnv()).then((c) => process.exit(c));
