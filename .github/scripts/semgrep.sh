#!/usr/bin/env bash
# Semgrep over the whole repository (CI and .github/scripts/ci-local.sh). Free registry ruleset, no login.
# Fails on ERROR-severity findings. No rules are excluded.
set -euo pipefail
cd "$(dirname "$0")/../.."

semgrep --config p/default --metrics=off --error --severity ERROR \
  --exclude node_modules --exclude out --exclude cache --exclude dist --exclude .next --exclude ci-local-out .
