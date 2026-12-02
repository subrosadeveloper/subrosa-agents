#!/bin/bash
# Runs the same steps as .github/workflows/ci.yml on this machine (macOS bash 3.2 safe).
#   /bin/bash .github/scripts/ci-local.sh
# Needs forge, bun, node, slither, semgrep and gitleaks on PATH (Foundry is looked up in ~/.foundry/bin too).
# Every step runs; the exit code is non-zero if any step failed. Logs go to ci-local-out/ (ignored by git).
# CI_LOCAL_SKIP="slither semgrep" skips the named steps.
set -u
export PATH="$HOME/.foundry/bin:$HOME/.bun/bin:$HOME/.local/bin:$PATH"
# bun: the one on PATH, else a known install (macOS Homebrew, the Linux runner box, ~/.bun); its folder goes first on
# PATH so every step (and bunx) runs the same bun
BUN="$(command -v bun 2>/dev/null || true)"
if [ -z "$BUN" ]; then
  for b in /opt/homebrew/bin/bun /usr/local/bin/bun /var/lib/subrosa-release/.bun/bin/bun /opt/subrosa/bin/bun; do
    if [ -x "$b" ]; then BUN="$b"; break; fi
  done
fi
if [ -n "$BUN" ]; then
  export PATH="$(dirname "$BUN"):$PATH"
else
  BUN=bun
  echo "ci-local: bun not found on PATH or in a known location; every bun step fails"
fi
ROOT="$(cd "$(dirname "$0")/../.." && pwd -P)"
OUT="$ROOT/ci-local-out"
mkdir -p "$OUT"
FAILED=""
PASSED=""

step() { # step <name> <dir> <command...>
  local name="$1" dir="$2"; shift 2
  case " ${CI_LOCAL_SKIP:-} " in *" $name "*) echo "skip  $name"; return 0;; esac
  if ( cd "$ROOT/$dir" && "$@" ) > "$OUT/$name.log" 2>&1; then
    echo "ok    $name"; PASSED="$PASSED $name"
  else
    echo "FAIL  $name  (log: $OUT/$name.log)"; FAILED="$FAILED $name"
  fi
}

step forge          contracts forge test
# the deep invariant profile (256 runs x 500 calls each, not-vacuous check after every run)
step forge-deep     contracts env FOUNDRY_PROFILE=deep forge test --match-path "test/invariant/*"
step sdk-install    sdk       bun install --frozen-lockfile
# the sdk tests and tsc import app code (app/src/config.ts needs zod): install app deps first, as the CI sdk job does
step app-install    app       bun install --frozen-lockfile
step sdk-test       sdk       bun run test
step sdk-tsc        sdk       bunx tsc --noEmit
step forge-build    contracts forge build
# TEST-7: storage layouts match contracts/storage-layout/; DEP-7: runtime sizes under 95% of EIP-170
step storage-layout .         /bin/bash .github/scripts/check-storage-layout.sh
step contract-sizes .         /bin/bash .github/scripts/check-contract-sizes.sh
# ARMED-GUARD: Deploy.s.sol and Apply.s.sol refuse an unarmed broadcast to 99901 (local anvil, port 48100-48149)
step armed-guard    .         /bin/bash app/scripts/deploy/test/test_forge_scripts_refuse_unarmed_99901.sh
# launch-day Phala enclave deploy: stub CLI and curl, nothing reaches Phala Cloud
step phala-deploy   .         /bin/bash app/scripts/deploy/test/test_phala_deploy.sh
# the read-only policy-limits printer: local anvil deploy, a plan and a vault, --fork against that anvil
step policy-limits  .         /bin/bash app/scripts/ops/test/test_policy_limits.sh
step app-test       app       bun test
# the admission model, P1 to P6 after every step: 200 seeds x 2,000 steps (app-test above runs its default 20 seeds)
step app-admission  app       env ADMISSION_MODEL=enforce ADMISSION_MODEL_SEEDS=200 ADMISSION_MODEL_STEPS=2000 bun test ./test/enclave/admission-model.test.ts
step app-tsc        app       bunx tsc --noEmit
# the public MCP server: keyless refusal, limits, Origin rules, landing page, every tool on a local anvil (48400-48499)
step mcp-test       app       bun test ./test/mcp/
step web-install    web       bun install --frozen-lockfile
# build first: tests/dist.banned.test.ts scans the fresh dist/
step web-build      web       bun run build
step web-vitest     web       bunx vitest run
# the landing site: frozen lockfile, no install scripts, static export (a neutral local origin; set the real one to deploy)
step site-deps      .         /bin/bash .github/scripts/check-site-deps.sh
step site-build     site      sh -c 'npm ci --ignore-scripts --no-audit --no-fund && NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_SITE_URL=http://localhost:3000 npm run build'
# the dashboard wiring and data-rule tests (vitest) and the roadmap test (bun)
step site-test      site      npm test
# SA-EXCEPTIONS: each inline slither-disable in contracts/src has its reason row in SECURITY.md
step slither-exceptions . /bin/bash .github/scripts/check-slither-exceptions.sh
step slither        contracts slither . --filter-paths "test/|src/mocks/|script/" --fail-high
step semgrep        .         /bin/bash .github/scripts/semgrep.sh
# both Vercel projects: pinned commands, pre-launch noindex on the app, ignoreCommand proved in full and shallow clones
step vercel-json    .         python3 -I .github/scripts/vercel/test_vercel_json.py
step sync-test      .         python3 -I .github/scripts/sync/test_sync_public.py
# the launch-day token bot: fake Bot API, local anvil (chain id 99901) with mock tokens, throwaway repos and key
step token-ca-test  .         python3 -I app/scripts/token-ca/test/test_token_ca.py
step token-ca-team  .         python3 -I app/scripts/token-ca/test/test_team_commands.py
# one name per service: sudoers, subrosa-deploy and subrosa-restart name only unit files in the repo
step service-names  .         python3 -I app/hosting/test_service_names.py
step api-caddy      .         python3 -I app/hosting/test_api_caddy.py
# D83: the rendered api host Caddyfile sends statements and enclave paths to the CVM gateway, the rest stays put
step api-caddy-render . python3 -I app/hosting/test_render_api_caddy.py
# D84: the edge secret is written root-only on the box, only its sha256 reaches the operator env, neither printed
step edge-secret   .         python3 -I app/hosting/test_edge_secret.py
step uptime-test    .         python3 -I app/hosting/test_uptime.py
# DR3-1: subrosa-deploy (root) never runs the runner's git config: planted gpg.ssh.program and smudge filter stay inert
step deploy-git     .         python3 -I app/hosting/test_deploy_git.py
# the release runner's rules and its GitHub Release root wrapper (posters: plain PNG files only, never a link)
step release-test   .         python3 -I app/scripts/release/test_release.py
step release-wrap   .         python3 -I app/scripts/release/test_wrappers.py
step invariants-rows .        /bin/bash .github/scripts/check-invariants-rows.sh
step monitor-test   app/scripts/monitor "$BUN" test
step hygiene       .         python3 -I .github/scripts/check-hygiene.py
# README contracts table == app/deployments/99901.json (passes and says so before the deploy), and the checker's own test
step readme-deployments . sh -c 'python3 -I .github/scripts/readme-deployments.py --check && python3 -I .github/scripts/test_readme_deployments.py'
step gitleaks       .         gitleaks git --redact --no-banner --log-opts="--all" -c .github/gitleaks.toml .

echo "passed:${PASSED:- none}"
if [ -n "$FAILED" ]; then echo "failed:$FAILED"; exit 1; fi
echo "ci-local: all steps passed"
