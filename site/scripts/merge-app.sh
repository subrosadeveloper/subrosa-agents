#!/usr/bin/env bash
# Builds the dashboard app (../web, the team's glass workspace) and adds it to the site's static export in out/.
# The app's index.html becomes out/app.html; vercel.json rewrites the app routes to it. Static files the site already
# has must be byte-identical, so the merge never changes a site file.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
web="$here/../web"
out="$here/out"
[ -d "$out" ] || { echo "merge-app: run next build first (no out/)" >&2; exit 1; }
# web/ pins Bun 1.4.4 (bun.lock is lockfile v2). Vercel's image ships Bun 1.3.14, which cannot read it (2026-11-30):
# use the machine's Bun only when it is exactly 1.4.4, else fetch that exact version through npm.
if [ "$(bun --version 2>/dev/null || true)" = "1.4.4" ]; then BUN=bun; else BUN="npx --yes bun@1.4.4"; fi
( cd "$web" && $BUN install --frozen-lockfile --ignore-scripts && $BUN run build )
dist="$web/dist"
# Vercel's build image has no cmp (2026-11-30): compare bytes with node, which every build has.
same() { node -e 'const f=require("fs");process.exit(f.readFileSync(process.argv[1]).equals(f.readFileSync(process.argv[2]))?0:1)' "$1" "$2"; }
cp "$dist/index.html" "$out/app.html"
( cd "$dist" && find . -type f ! -name index.html ) | while read -r f; do
  dest="$out/${f#./}"
  if [ -e "$dest" ]; then
    same "$dist/$f" "$dest" || { echo "merge-app: $f differs from the site's copy" >&2; exit 1; }
  else
    mkdir -p "$(dirname "$dest")"; cp "$dist/$f" "$dest"
  fi
done
echo "merge-app: app.html and $(ls "$dist/app-assets" | wc -l | tr -d ' ') app chunks added"
