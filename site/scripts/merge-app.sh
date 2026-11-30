#!/usr/bin/env bash
# Builds the dashboard app (../web, the team's glass workspace) and adds it to the site's static export in out/.
# The app's index.html becomes out/app.html; vercel.json rewrites the app routes to it. Static files the site already
# has must be byte-identical, so the merge never changes a site file.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
web="$here/../web"
out="$here/out"
[ -d "$out" ] || { echo "merge-app: run next build first (no out/)" >&2; exit 1; }
# web/ pins Bun 1.4.4 (bun.lock); use the machine's Bun when it has one, else fetch that exact version through npm.
if command -v bun >/dev/null 2>&1; then BUN=bun; else BUN="npx --yes bun@1.4.4"; fi
( cd "$web" && $BUN install --frozen-lockfile --ignore-scripts && $BUN run build )
dist="$web/dist"
cp "$dist/index.html" "$out/app.html"
( cd "$dist" && find . -type f ! -name index.html ) | while read -r f; do
  dest="$out/${f#./}"
  if [ -e "$dest" ]; then
    cmp -s "$dist/$f" "$dest" || { echo "merge-app: $f differs from the site's copy" >&2; exit 1; }
  else
    mkdir -p "$(dirname "$dest")"; cp "$dist/$f" "$dest"
  fi
done
echo "merge-app: app.html and $(ls "$dist/app-assets" | wc -l | tr -d ' ') app chunks added"
