#!/bin/bash
# DEPS-1 and DEPS-2 for the npm site: every dependency in site/package.json is an exact version that matches
# site/package-lock.json, and site/.npmrc carries the 7-day release-age rule (min-release-age=7, the npm form of
# minimumReleaseAge = 604800 in app, sdk and web bunfig.toml). Exit 1 on any miss. Run by ci-local and ci.yml.
#   /bin/bash .github/scripts/check-site-deps.sh
cd "$(dirname "$0")/../../site" || exit 1
fail=0
grep -qx 'min-release-age=7' .npmrc 2>/dev/null || { echo "site/.npmrc: missing min-release-age=7"; fail=1; }
node -e '
const p = require("./package.json"), l = require("./package-lock.json");
let bad = 0;
for (const k of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
  for (const [n, v] of Object.entries(p[k] || {})) {
    if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(v)) { console.log(`site ${k} ${n}: "${v}" is not an exact version`); bad = 1; continue; }
    const got = (l.packages["node_modules/" + n] || {}).version;
    if (got !== v) { console.log(`site ${k} ${n}: package.json ${v}, lockfile ${got}`); bad = 1; }
    if ((l.packages[""][k] || {})[n] !== v) { console.log(`site ${k} ${n}: lockfile root entry differs`); bad = 1; }
  }
}
process.exit(bad);' || fail=1
[ "$fail" = 0 ] && echo "site deps: exact pins match the lockfile; 7-day release age set"
exit "$fail"
