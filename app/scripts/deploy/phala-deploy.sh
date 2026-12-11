#!/bin/bash
# Launch day: put the enclave (app/compose.yaml) on Phala Cloud as a TDX CVM for chain 99901.
#   /bin/bash app/scripts/deploy/phala-deploy.sh [--dry-run]   checks and prints the plan, sends nothing (default)
#   /bin/bash app/scripts/deploy/phala-deploy.sh --apply       deploys after a passing dry run (lead, after the "go")
#   /bin/bash app/scripts/deploy/phala-deploy.sh --teardown    prints the delete command for the owner (runs nothing)
#   /bin/bash app/scripts/deploy/phala-deploy.sh --upgrade     D86 enclave batch: moves the LINKED CVM (named in
#     app/deployments/99901.enclave.json) to the image pinned in the compose. Compose only (`phala deploy --cvm-id`, no
#     env, no create-only flags, never --confirm-data-wipe): the sealed /data volume and the encrypted env stay; never
#     creates or deletes a CVM. Then health (composeHash, version, same statements book) and attestation, and the record
#     is updated. Exit 1: stopped before anything was sent (the old CVM is untouched). Exit 3: the update was sent and a
#     check failed (the caller puts the previous compose back with another --upgrade).
# Launch in two stages (2026-12-07): the receipt books need the reporter address, which exists only inside the CVM
# (reporter/v1), and the reporter needs the books. So:
#   --stage1 / --stage1-apply   the CVM without the books env: the reporter is sealed a sentinel book id no book can
#     have (a keccak output is never 0x0...01), so it logs `statements reporter=<address>` (statements/main.ts) and
#     refuses until stage 2. Apply checks the enclave health only, reads the reporter address from the CVM logs and the
#     compose hash from cvms get, saves the attestation and writes the enclave record with stage 1, reporter and
#     composeHash. Then the Safe opens both books (docs/launch/owner/04-safe-books.sh <reporter> <composeHash>).
#   --books / --books-apply     after book-env.sh wrote the real books env: the same sealed env with the real book ids
#     and opened days, pushed to the SAME CVM (`envs update`, then `cvms restart`; compose unchanged, so the reporter
#     key and compose hash stay), then the full health checks (daily and weekly book ids) and the attestation.
# The owner logs the CLI in once in his own Terminal (`npx -y phala@<pin> login`, device flow); this script never sees a
# token. Secrets go only into the sealed env file (mode 600 under ~/.subrosa/phala) and reach the CVM encrypted to its
# key (`phala envs encrypt`, X25519, readable only inside the CVM). Values are never printed: errors name the variable.
# Inputs: app/deployments/99901.json (deploy record), app/deployments/99901.books.env (book-env.sh),
# ~/.subrosa/phala/99901.operator.env (600: token hashes, region, statements RPC and database), PHALA_IMAGE_REPO (the
# registry path of the linux/amd64 image; the digest comes from app/compose.yaml). macOS bash 3.2.
set -eu
umask 077

# phala CLI pin: 1.2.7, published 2026-11-12T16:17:27Z (npm view phala time, read 2026-12-01; latest was 1.2.9 of 11-26)
PHALA_PIN="1.2.7"
PHALA_PIN_DATE="2026-11-12"
CHAIN=99901
NET_FOR_CHAIN=mainnet
INSTANCE=tdx.medium
DISK=20G
HOURLY_USD=0.116
# D83: the ports app/compose.yaml publishes; the gateway serves each at https://<app_id>-<port>.<gateway domain>
ENCLAVE_PORT=8787
STATEMENTS_PORT=8790

NPX="${PHALA_NPX:-/opt/homebrew/bin/npx}"
CURL="${PHALA_CURL:-/usr/bin/curl}"
JQ=/usr/bin/jq
SHASUM=/usr/bin/shasum
STAT=/usr/bin/stat
filemode() { if [ "$(uname -s)" = Darwin ]; then $STAT -f %Lp "$1"; else $STAT -c %a "$1"; fi; }
SED=/usr/bin/sed
AWK=/usr/bin/awk
GREP=/usr/bin/grep
SORT=/usr/bin/sort
DATE=/bin/date

D_DIR="$(cd "$(dirname "$0")" && pwd -P)"
APP_DIR="$(cd "$D_DIR/../.." && pwd -P)"
DEPLOY_DIR="${SUBROSA_DEPLOYMENTS_DIR:-$APP_DIR/deployments}"
OUT_DIR="${SUBROSA_OUT_DIR:-$D_DIR/out}/$CHAIN"
PHALA_DIR="${SUBROSA_PHALA_DIR:-$HOME/.subrosa/phala}"
SRC_COMPOSE="${SUBROSA_PHALA_COMPOSE:-$APP_DIR/compose.yaml}"
NAME="${PHALA_CVM_NAME:-subrosa-enclave}"
REPO="${PHALA_IMAGE_REPO:-}"
TRIES="${PHALA_HEALTH_TRIES:-30}"
NAP="${PHALA_HEALTH_SLEEP:-10}"

RECORD="$DEPLOY_DIR/$CHAIN.json"
BOOKS="$DEPLOY_DIR/$CHAIN.books.env"
OP_ENV="$PHALA_DIR/$CHAIN.operator.env"
SEALED="$PHALA_DIR/$CHAIN.sealed.env"
STAMP="$PHALA_DIR/$CHAIN.dryrun.ok"
LOG_DIR="$PHALA_DIR/logs"
CVM_COMPOSE="$OUT_DIR/phala-compose.yaml"
ENCLAVE_REC="$DEPLOY_DIR/$CHAIN.enclave.json"
CLI_SHOWN="$NPX -y phala@$PHALA_PIN"
export NO_UPDATE_NOTIFIER=1 npm_config_update_notifier=false npm_config_fund=false

die() { printf 'STOP: %s\n' "$*" >&2; exit 1; }
say() { printf '%s\n' "$*"; }
phala() { "$NPX" -y "phala@$PHALA_PIN" "$@"; }
BLOCKERS=""
NBLOCK=0
block() { BLOCKERS="$BLOCKERS
  - $*"; NBLOCK=$((NBLOCK + 1)); }
is_hex64() { printf '%s' "$1" | $GREP -Eq '^[0-9a-f]{64}$'; }
in_list() { case " $2 " in *" $1 "*) return 0 ;; esac; return 1; }
env_get() { $AWK -v k="$1" 'index($0, k "=") == 1 { print substr($0, length(k) + 2); exit }' "$2"; }
# the gateway URL of one published port: the public_urls entry for <app_id>-<port>, else built from app_id and
# gateway_domain (both are in `cvms get --json`); https only, lower-case host, no path. Empty when neither is there.
gw_url() { # gw_url <cvms get json> <port>
  local u LC_ALL=C
  u="$(printf '%s' "$1" | $JQ -r --arg p "$2" '
    ([.public_urls[]? | .app? // empty | strings | sub("/+$"; "") | select(test("^https://[^/]+-" + $p + "[.]"))] | first)
    // (if ((.app_id // "") | strings | length) > 0 and ((.gateway_domain // "") | strings | length) > 0
        then "https://" + (.app_id | sub("^app_"; "")) + "-" + $p + "." + .gateway_domain else empty end)
    // empty' 2>/dev/null || true)"
  case "$u" in *[!a-z0-9.:/-]*) u="" ;; esac
  printf '%s' "$u" | $GREP -Eq "^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?-$2\.[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?\$" || u=""
  printf '%s' "$u"
}

USAGE="usage: phala-deploy.sh [--dry-run|--apply|--teardown|--upgrade|--stage1|--stage1-apply|--books|--books-apply]"
MODE="${1:---dry-run}"
STAGE=""
case "$MODE" in
  --dry-run|--apply|--teardown|--upgrade) ;;
  --stage1) STAGE=1; MODE=--dry-run ;;
  --stage1-apply) STAGE=1; MODE=--apply ;;
  --books) STAGE=2; MODE=--dry-run ;;
  --books-apply) STAGE=2; MODE=--apply ;;
  -h|--help) $SED -n '2,27p' "$0"; exit 0 ;;
  *) die "$USAGE" ;;
esac
[ $# -le 1 ] || die "$USAGE"
# stage 1 seals this in place of the daily book id: bookId() is a keccak output, so no book can ever have it
STAGE1_BOOK="0x$(printf '%063d' 0)1"
[ -z "$STAGE" ] || STAMP="$PHALA_DIR/$CHAIN.dryrun.stage$STAGE.ok"
printf '%s' "$NAME" | $GREP -Eq '^[a-z0-9][a-z0-9-]{2,39}$' || die "PHALA_CVM_NAME must be 3 to 40 of a-z 0-9 -"

if [ "$MODE" = "--teardown" ]; then
  say "Teardown is the owner's step (it deletes the CVM and its sealed volumes; nothing here runs it)."
  say "Users' exits do not depend on the enclave: withdrawals stay on chain."
  say "Run in your own Terminal:"
  say "  $CLI_SHOWN cvms delete $NAME"
  exit 0
fi

[ -x "$JQ" ] || die "jq not found at $JQ"
[ -x "$NPX" ] || die "npx not found at $NPX (install Node, or set PHALA_NPX to its full path)"
if [ "$MODE" = "--apply" ] && [ ! -f "$RECORD" ]; then
  die "no deploy record at $RECORD: deploy the contracts (deploy.sh $CHAIN) before the enclave"
fi
if [ "$MODE" = "--upgrade" ]; then
  [ -f "$ENCLAVE_REC" ] || die "no enclave record at $ENCLAVE_REC: --upgrade only moves the CVM that --apply created"
  LINKED="$($JQ -r '.cvm // empty' "$ENCLAVE_REC" 2>/dev/null || true)"
  [ "$LINKED" = "$NAME" ] || die "the enclave record links CVM '${LINKED:-none}', not '$NAME': --upgrade only moves the linked CVM"
fi
if [ "$STAGE" = 2 ]; then
  [ -f "$ENCLAVE_REC" ] || die "no enclave record at $ENCLAVE_REC: run --stage1-apply first (--books only reseals the stage 1 CVM)"
  [ "$($JQ -r '.stage // empty' "$ENCLAVE_REC" 2>/dev/null || true)" = 1 ] || die "the enclave record at $ENCLAVE_REC is not at stage 1: --books runs once, after --stage1-apply"
  LINKED="$($JQ -r '.cvm // empty' "$ENCLAVE_REC" 2>/dev/null || true)"
  [ "$LINKED" = "$NAME" ] || die "the enclave record links CVM '${LINKED:-none}', not '$NAME'"
  REC_HASH="$($JQ -r '.composeHash // empty' "$ENCLAVE_REC")"
  REC_REPORTER="$($JQ -r '.reporter // empty' "$ENCLAVE_REC")"
fi
mkdir -p "$OUT_DIR" "$PHALA_DIR" "$LOG_DIR"

# 1. the CLI is logged in (read-only; the owner logs in, never this script)
STATUS_OUT="$(phala status 2>&1)" && st=0 || st=$?
if [ "$st" -ne 0 ] || printf '%s' "$STATUS_OUT" | $GREP -Eqi 'not authenticated|not logged in'; then
  block "phala CLI is not logged in: the owner runs '$CLI_SHOWN login' in his own Terminal"
else
  say "phala status: logged in"
fi
STATUS_OUT=""

# 2. the compose for the CVM: every image pinned by the one digest in app/compose.yaml, under the registry path
[ -f "$SRC_COMPOSE" ] || die "compose not found: $SRC_COMPOSE"
DIGESTS="$($SED -n 's/^[[:space:]]*image:[[:space:]]*//p' "$SRC_COMPOSE" | $SORT -u)"
DIGEST=""
for img in $DIGESTS; do
  d="$(printf '%s' "$img" | $SED -n 's/^subrosa-enclave@sha256:\([0-9a-f]\{64\}\)$/\1/p')"
  if [ -z "$d" ]; then block "compose image '$img' is not subrosa-enclave@sha256:<64 hex>"; continue; fi
  [ -z "$DIGEST" ] || [ "$DIGEST" = "$d" ] || block "compose images use different digests"
  DIGEST="$d"
done
[ -n "$DIGEST" ] || block "compose names no image digest"
if [ -z "$REPO" ]; then
  block "PHALA_IMAGE_REPO is not set (registry path of the linux/amd64 image, e.g. docker.io/<org>/subrosa-enclave)"
elif ! printf '%s' "$REPO" | $GREP -Eq '^[a-z0-9.-]+(:[0-9]+)?(/[a-z0-9._-]+)+$'; then
  block "PHALA_IMAGE_REPO is not a registry path (host/path, lower case, no tag or digest)"
fi
TMPC="$CVM_COMPOSE.tmp.$$"
$SED "s#^\([[:space:]]*image:[[:space:]]*\)subrosa-enclave@sha256:#\1$REPO@sha256:#" "$SRC_COMPOSE" > "$TMPC"
mv "$TMPC" "$CVM_COMPOSE"
chmod 644 "$CVM_COMPOSE"
COMPOSE_SHA="$($SHASUM -a 256 "$CVM_COMPOSE" | $AWK '{print $1}')"
for p in "$ENCLAVE_PORT" "$STATEMENTS_PORT"; do
  $GREP -Eq "^[[:space:]]*- \"$p:$p\"\$" "$SRC_COMPOSE" || block "the compose does not publish port $p (D83: the gateway serves it to the api host)"
done
ALLOWED="$($GREP -o '\${[A-Z_][A-Z0-9_]*' "$CVM_COMPOSE" | $SED 's/^\${//' | $SORT -u | tr '\n' ' ')"

# ---- upgrade (D86 enclave batch): compose only, the linked CVM, sealed /data and the encrypted env stay ----
if [ "$MODE" = "--upgrade" ]; then
  if [ "$NBLOCK" -gt 0 ]; then
    printf 'STOP: %s blocker(s), nothing sent:%s\n' "$NBLOCK" "$BLOCKERS" >&2
    exit 1
  fi
  VERSION="$($JQ -r .version "$APP_DIR/package.json")"
  LOG="$LOG_DIR/upgrade-$($DATE -u +%Y%m%dT%H%M%SZ).log"
  : > "$LOG"
  # the CVM must exist already: this mode never creates one (a missing CVM is the owner's --apply, never a batch)
  J="$(phala cvms get "$NAME" --json 2>> "$LOG")" || die "no CVM named $NAME: --upgrade never creates one (log: $LOG)"
  OLD_HASH="$(printf '%s' "$J" | $JQ -r '.compose_hash // empty' 2>/dev/null || true)"
  CVM_ID="$(printf '%s' "$J" | $JQ -r '.app_id // empty' 2>/dev/null || true)"
  printf '%s' "$CVM_ID" | $GREP -Eq '^(app_)?[0-9a-f]{40}$' || CVM_ID="$NAME"
  [ -n "$OLD_HASH" ] || die "cvms get names no compose_hash for $NAME (log: $LOG)"
  URL="$(gw_url "$J" "$ENCLAVE_PORT")"
  SURL="$(gw_url "$J" "$STATEMENTS_PORT")"
  [ -n "$URL" ] && [ -n "$SURL" ] || die "no gateway URLs for ports $ENCLAVE_PORT and $STATEMENTS_PORT from cvms get (log: $LOG)"
  BOOK_BEFORE="$("$CURL" -fsS --max-time 10 "$SURL/v1/epochs/latest" 2>> "$LOG" | $JQ -r '.bookId // empty' 2>/dev/null | tr 'A-F' 'a-f' || true)"
  say "upgrading $NAME ($CVM_ID) from compose hash $OLD_HASH to $REPO@sha256:$DIGEST (log: $LOG)"
  # compose only: no -e (the encrypted env stays), no create-only flag, never --confirm-data-wipe (sealed /data stays)
  if ! phala deploy --cvm-id "$CVM_ID" -c "$CVM_COMPOSE" --wait >> "$LOG" 2>&1; then
    printf 'STOP: phala deploy --cvm-id failed after it was sent (log: %s)\n' "$LOG" >&2
    exit 3
  fi
  sent_fail() { printf 'STOP: %s (the update was sent; put the previous compose back with --upgrade)\n' "$*" >&2; exit 3; }
  i=0; CVM_HASH=""; GOT_HASH=""; GOT_VER=""; GOT_BOOK=""
  while [ "$i" -lt "$TRIES" ]; do
    i=$((i + 1))
    J="$(phala cvms get "$NAME" --json 2>> "$LOG" || true)"
    CVM_HASH="$(printf '%s' "$J" | $JQ -r '.compose_hash // empty' 2>/dev/null || true)"
    if [ -n "$CVM_HASH" ] && [ "$CVM_HASH" != "$OLD_HASH" ]; then
      H="$("$CURL" -fsS --max-time 10 "$URL/v1/health" 2>> "$LOG" || true)"
      GOT_HASH="$(printf '%s' "$H" | $JQ -r '.composeHash // empty' 2>/dev/null || true)"
      GOT_VER="$(printf '%s' "$H" | $JQ -r '.version // empty' 2>/dev/null || true)"
      S="$("$CURL" -fsS --max-time 10 "$SURL/v1/epochs/latest" 2>> "$LOG" || true)"
      GOT_BOOK="$(printf '%s' "$S" | $JQ -r '.bookId // empty' 2>/dev/null | tr 'A-F' 'a-f' || true)"
      if [ "$GOT_HASH" = "$CVM_HASH" ] && [ "$GOT_VER" = "$VERSION" ] && { [ -z "$BOOK_BEFORE" ] || [ "$GOT_BOOK" = "$BOOK_BEFORE" ]; }; then
        break
      fi
    fi
    [ "$i" -lt "$TRIES" ] && sleep "$NAP"
  done
  [ -n "$CVM_HASH" ] && [ "$CVM_HASH" != "$OLD_HASH" ] || sent_fail "the CVM still reports compose hash ${CVM_HASH:-none} after $TRIES tries"
  if [ "$GOT_HASH" != "$CVM_HASH" ] || [ "$GOT_VER" != "$VERSION" ]; then
    sent_fail "health mismatch at $URL/v1/health: composeHash '${GOT_HASH:-none}' vs CVM '$CVM_HASH', version '${GOT_VER:-none}' vs '$VERSION'"
  fi
  if [ -n "$BOOK_BEFORE" ] && [ "$GOT_BOOK" != "$BOOK_BEFORE" ]; then
    sent_fail "statements at $SURL/v1/epochs/latest serve book '${GOT_BOOK:-none}', before the upgrade '$BOOK_BEFORE' (sealed /data lost?)"
  fi
  ATT="$OUT_DIR/attestation.json"
  phala cvms attestation "$NAME" --json > "$ATT" 2>> "$LOG" || sent_fail "phala cvms attestation failed (log: $LOG)"
  $GREP -qF "$CVM_HASH" "$ATT" || sent_fail "attestation $ATT does not name compose hash $CVM_HASH"
  AT="$($DATE -u +%Y-%m-%dT%H:%M:%SZ)"
  $JQ --arg ch "$CVM_HASH" --arg old "$OLD_HASH" --arg v "$VERSION" --arg img "$REPO@sha256:$DIGEST" --arg cs "$COMPOSE_SHA" \
    --arg cli "phala@$PHALA_PIN" --arg at "$AT" \
    '. + {composeHash:$ch, previousComposeHash:$old, version:$v, image:$img, composeFileSha256:$cs, cli:$cli, upgradedAt:$at}' \
    "$ENCLAVE_REC" > "$ENCLAVE_REC.tmp.$$" || sent_fail "could not update $ENCLAVE_REC"
  chmod 644 "$ENCLAVE_REC.tmp.$$"
  mv "$ENCLAVE_REC.tmp.$$" "$ENCLAVE_REC"
  say "enclave upgraded: composeHash $CVM_HASH (was $OLD_HASH), version $VERSION, image $REPO@sha256:$DIGEST, attestation $ATT"
  say "UPGRADED composeHash=$CVM_HASH digest=sha256:$DIGEST"
  exit 0
fi

# 3. the sealed env: derived values, the books env, the operator env; only keys the compose forwards
TMPE="$PHALA_DIR/.sealed.$$"
trap 'rm -f "$TMPE"' EXIT
: > "$TMPE"
SEEN=""
DROPPED=""
add() { # add <key> <value> <source>
  if ! in_list "$1" "$ALLOWED"; then DROPPED="$DROPPED $1"; return 0; fi
  if in_list "$1" "$SEEN"; then block "$1 is set twice ($3)"; return 0; fi
  SEEN="$SEEN $1"
  printf '%s=%s\n' "$1" "$2" >> "$TMPE"
}
if [ -f "$RECORD" ]; then
  rc="$($JQ -r '.chainId // empty' "$RECORD" 2>/dev/null || true)"
  [ "$rc" = "$CHAIN" ] || block "deploy record $RECORD has chainId '$rc', expected $CHAIN"
  add NET "$NET_FOR_CHAIN" derived
  add STATEMENTS_CHAIN_ID "$CHAIN" derived
else
  block "no deploy record at $RECORD (needed for the sealed env; --apply refuses without it)"
fi
DERIVED="NET STATEMENTS_CHAIN_ID STATEMENTS_BOOK_ID STATEMENTS_BOOK_OPENED STATEMENTS_WEEKLY_BOOK_ID STATEMENTS_WEEKLY_BOOK_OPENED"
if [ "$STAGE" = 1 ]; then
  # no book exists yet: the sentinel keeps the reporter refusing (it logs its address first); weekly stays off
  add STATEMENTS_BOOK_ID "$STAGE1_BOOK" "stage 1 sentinel"
  add STATEMENTS_BOOK_OPENED "$($DATE -u +%Y-%m-%d)" "stage 1 sentinel"
elif [ -f "$BOOKS" ]; then
  if [ "$STAGE" = 2 ]; then
    for k in STATEMENTS_BOOK_ID STATEMENTS_WEEKLY_BOOK_ID; do
      [ -n "$(env_get "$k" "$BOOKS")" ] || block "$k is missing from $BOOKS: the Safe opens both books together (04-safe-books.sh), then book-env.sh"
    done
    [ "$(env_get STATEMENTS_BOOK_ID "$BOOKS")" != "$STAGE1_BOOK" ] || block "STATEMENTS_BOOK_ID in $BOOKS is the stage 1 sentinel"
  fi
  for k in STATEMENTS_BOOK_ID STATEMENTS_BOOK_OPENED STATEMENTS_WEEKLY_BOOK_ID STATEMENTS_WEEKLY_BOOK_OPENED; do
    v="$(env_get "$k" "$BOOKS")"
    case "$k" in
      STATEMENTS_BOOK_ID) printf '%s' "$v" | $GREP -Eq '^0x[0-9a-fA-F]{64}$' || block "$k in $BOOKS is not a 32-byte hex id" ;;
      STATEMENTS_BOOK_OPENED) printf '%s' "$v" | $GREP -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' || block "$k in $BOOKS is not YYYY-MM-DD" ;;
    esac
    [ -z "$v" ] || add "$k" "$v" "$BOOKS"
  done
else
  block "no books env at $BOOKS (run: /bin/bash app/scripts/deploy/book-env.sh $CHAIN <rpcUrl>)"
fi
if [ ! -f "$OP_ENV" ]; then
  block "no operator env at $OP_ENV (mode 600; keys: ENCLAVE_OPERATOR_TOKEN_SHA256 ENCLAVE_BOT_TOKEN_SHA256 ENCLAVE_EDGE_SECRET_SHA256 REGION_* STATEMENTS_RPC_URL STATEMENTS_DATABASE_URL ENCLAVE_MAINNET_PROOFS_JSON)"
else
  [ "$(filemode "$OP_ENV")" = 600 ] || block "operator env $OP_ENV must be mode 600 (chmod 600 it)"
  [ -O "$OP_ENV" ] || block "operator env $OP_ENV is not owned by this user"
  n=0
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    case "$line" in ''|'#'*) continue ;; *=*) ;; *) block "operator env line $n has no '='"; continue ;; esac
    k="${line%%=*}"; v="${line#*=}"
    printf '%s' "$k" | $GREP -Eq '^[A-Z_][A-Z0-9_]*$' || { block "operator env line $n: bad variable name"; continue; }
    if in_list "$k" "$DERIVED"; then block "operator env sets $k, which comes from the deploy record or books env"; continue; fi
    in_list "$k" "$ALLOWED" || { block "operator env sets $k, which the compose does not forward"; continue; }
    add "$k" "$v" "$OP_ENV"
  done < "$OP_ENV"
  line=""; v=""
fi
val() { env_get "$1" "$TMPE"; }
for k in ENCLAVE_OPERATOR_TOKEN_SHA256 ENCLAVE_BOT_TOKEN_SHA256; do
  is_hex64 "$(val "$k")" || block "$k must be the sha256 (64 lower-case hex) of the token"
done
# D84: the sha256 of the edge secret the box Caddy sends (x-subrosa-edge). The gateway URLs are public, so without it
# anyone could assert a country; a NET=mainnet enclave refuses to boot without it (app/src/enclave/config.ts).
if [ "$NET_FOR_CHAIN" = mainnet ] && ! in_list ENCLAVE_EDGE_SECRET_SHA256 "$ALLOWED"; then
  block "the compose does not forward ENCLAVE_EDGE_SECRET_SHA256: a NET=mainnet enclave refuses to boot (D84); add it to app/compose.yaml and re-run app/scripts/enclave/app-compose.sh"
elif [ "$NET_FOR_CHAIN" = mainnet ] || [ -n "$(val ENCLAVE_EDGE_SECRET_SHA256)" ]; then
  is_hex64 "$(val ENCLAVE_EDGE_SECRET_SHA256)" || block "ENCLAVE_EDGE_SECRET_SHA256 must be the sha256 (64 lower-case hex) of the edge secret in Caddy's env file (app/hosting/README.md, D84)"
fi
if [ "$(val REGION_CLOSED)" != "1" ]; then
  case "$(val REGION_MODE)" in
    ''|header) [ -n "$(val REGION_TRUSTED_PROXIES)" ] || block "REGION_TRUSTED_PROXIES is empty (REGION_MODE=header), or set REGION_CLOSED=1" ;;
    db) [ -n "$(val REGION_DBIP_CSV)" ] || block "REGION_DBIP_CSV is empty (REGION_MODE=db), or set REGION_CLOSED=1" ;;
    *) block "REGION_MODE must be header or db" ;;
  esac
fi
if in_list STATEMENTS_RPC_URL "$ALLOWED"; then
  case "$(val STATEMENTS_RPC_URL)" in https://*) ;; *) block "STATEMENTS_RPC_URL must be an https URL" ;; esac
fi
if in_list STATEMENTS_DATABASE_URL "$ALLOWED"; then
  case "$(val STATEMENTS_DATABASE_URL)" in postgres://*|postgresql://*) ;; *) block "STATEMENTS_DATABASE_URL must be a postgres:// URL" ;; esac
fi
# the agent-cannot-withdraw flags: exactly one of the inline JSON (sealed here, the only way to reach the CVM: its root
# fs is read-only and /data is sealed) or a path inside the CVM. Same strict rules as app/src/enclave/config.ts
# mainnetGuard: a compact JSON object, known venue ids only (sdk/src/policy.ts HL_VENUES), every value exactly
# "VERIFIED", every enabled venue named. Values are never printed.
PROOF_VENUES="hl-core hl-tradexyz hl-kinetiq"
if [ "$NET_FOR_CHAIN" = mainnet ]; then
  if ! in_list ENCLAVE_MAINNET_PROOFS_JSON "$ALLOWED" && ! in_list ENCLAVE_MAINNET_PROOFS "$ALLOWED"; then
    block "the compose forwards neither ENCLAVE_MAINNET_PROOFS_JSON nor ENCLAVE_MAINNET_PROOFS: a NET=mainnet enclave refuses to boot (app/src/enclave/config.ts mainnetGuard); add one to app/compose.yaml and re-run app/scripts/enclave/app-compose.sh"
  else
    pj="$(val ENCLAVE_MAINNET_PROOFS_JSON)"; pf="$(val ENCLAVE_MAINNET_PROOFS)"
    if [ -n "$pj" ] && [ -n "$pf" ]; then
      block "set ENCLAVE_MAINNET_PROOFS_JSON or ENCLAVE_MAINNET_PROOFS in the operator env, not both"
    elif [ -z "$pj" ] && [ -z "$pf" ]; then
      block "ENCLAVE_MAINNET_PROOFS_JSON is not set (the agent-cannot-withdraw flags as one line of JSON, e.g. {\"hl-tradexyz\":\"VERIFIED\"}; or ENCLAVE_MAINNET_PROOFS, a path inside the CVM)"
    elif [ -n "$pj" ]; then
      enabled="$(val ENCLAVE_VENUES)"; [ -n "$enabled" ] || enabled="hl-tradexyz,hl-kinetiq"
      if ! printf '%s' "$pj" | $JQ -e --arg known "$PROOF_VENUES" --arg on "$enabled" '
          type == "object"
          and (to_entries | all(.value == "VERIFIED"))
          and (keys - ($known | split(" ")) | length == 0)
          and (($on | split(",")) - keys | length == 0)' > /dev/null 2>&1; then
        block "ENCLAVE_MAINNET_PROOFS_JSON must be a JSON object of known venue ids ($PROOF_VENUES) to exactly \"VERIFIED\", naming every enabled venue"
      elif [ "$(printf '%s' "$pj" | $JQ -c . 2>/dev/null)" != "$pj" ]; then
        block "ENCLAVE_MAINNET_PROOFS_JSON must be compact JSON on one line (jq -c)"
      fi
    fi
  fi
fi

if [ "$NBLOCK" -gt 0 ]; then
  rm -f "$TMPE" "$STAMP"
  printf 'STOP: %s blocker(s), nothing sent:%s\n' "$NBLOCK" "$BLOCKERS" >&2
  exit 1
fi
mv "$TMPE" "$SEALED"
chmod 600 "$SEALED"
KEYS="$($AWK -F= '{print $1}' "$SEALED" | tr '\n' ' ')"
DIGEST_ALL="$(printf '%s %s %s %s %s' "$PHALA_PIN" "$NAME" "$COMPOSE_SHA" "$($SHASUM -a 256 "$SEALED" | $AWK '{print $1}')" "$INSTANCE/$DISK" | $SHASUM -a 256 | $AWK '{print $1}')"
VERSION="$($JQ -r .version "$APP_DIR/package.json")"

say ""
say "Phala enclave deploy plan (chain $CHAIN, NET=$NET_FOR_CHAIN)"
say "  CLI:        $CLI_SHOWN (published $PHALA_PIN_DATE)"
say "  CVM:        $NAME, $INSTANCE, disk $DISK, logs private (--no-public-logs), secure time on"
$AWK -v h="$HOURLY_USD" 'BEGIN { printf "  cost:       $%.3f per hour (about $%.2f a day, $%.2f a month of 730 h); $30 lasts about %d h (%.1f days)\n", h, h*24, h*730, 30/h, 30/h/24 }'
say "  compose:    $CVM_COMPOSE (sha256 $COMPOSE_SHA)"
say "  image:      $REPO@sha256:$DIGEST"
say "  sealed env: $SEALED (mode 600; values never shown)"
say "  keys:       $KEYS"
[ -z "$DROPPED" ] || say "  not sealed (the compose does not forward them):$DROPPED"
case "$STAGE" in
  1) say "  stage 1: no book exists yet; the reporter gets the sentinel book id, logs its address and refuses until --books" ;;
  2) say "  stage 2: the real books env goes to the stage 1 CVM $NAME (compose hash ${REC_HASH:-none}, reporter ${REC_REPORTER:-none})" ;;
esac
case "$STAGE" in 1) say "  on --stage1-apply:" ;; 2) say "  on --books-apply:" ;; *) say "  on --apply:" ;; esac
if [ "$STAGE" = 2 ]; then
  say "    1. cvms get $NAME --json: the CVM exists and its compose hash is still ${REC_HASH:-none} (no compose change, no deploy)"
  say "    2. $CLI_SHOWN envs encrypt $NAME -n -e $SEALED   (X25519 to the CVM's key, kept in memory)"
  say "    3. $CLI_SHOWN envs update $NAME --encrypted-env <that hex>, then $CLI_SHOWN cvms restart $NAME   (sealed /data stays)"
else
  say "    1. $CLI_SHOWN deploy -c $CVM_COMPOSE -n $NAME -t $INSTANCE --disk-size $DISK --no-public-logs --secure-time --wait   (no env on this call)"
  say "    2. $CLI_SHOWN envs encrypt $NAME -n -e $SEALED   (X25519 to the CVM's key, kept in memory)"
  say "    3. $CLI_SHOWN envs update $NAME --encrypted-env <that hex>"
fi
say "    4. cvms get $NAME --json: the gateway URLs of ports $ENCLAVE_PORT (enclave api) and $STATEMENTS_PORT (statements) and the compose hash;"
if [ "$STAGE" = 1 ]; then
  say "       GET <enclaveUrl>/v1/health must report that composeHash and version $VERSION (statements refuses until stage 2);"
  say "       cvms logs $NAME: exactly one 'statements reporter=<address>' (the reporter/v1 address, public)"
else
  say "       GET <enclaveUrl>/v1/health must report that composeHash and version $VERSION; GET <statementsUrl>/v1/epochs/latest must name the daily book"
  [ "$STAGE" != 2 ] || say "       and GET <statementsUrl>/v1/weekly/epochs/latest the weekly book"
fi
say "    5. cvms attestation $NAME --json saved to $OUT_DIR/attestation.json, must name the compose hash"
case "$STAGE" in
  1) say "    6. writes $ENCLAVE_REC (stage 1, reporter, composeHash, enclaveUrl, statementsUrl) and prints the Safe books command" ;;
  2) say "    6. updates $ENCLAVE_REC (stage 2, book ids, booksAt)" ;;
  *) say "    6. writes $ENCLAVE_REC (enclaveUrl, statementsUrl, composeHash)" ;;
esac

if [ "$MODE" = "--dry-run" ]; then
  printf '%s\n' "$DIGEST_ALL" > "$STAMP"
  case "$STAGE" in
    1) say "DRY RUN: nothing sent (only the read-only 'phala status'). Next: --stage1-apply after the owner's go." ;;
    2) say "DRY RUN: nothing sent (only the read-only 'phala status'). Next: --books-apply." ;;
    *) say "DRY RUN: nothing sent (only the read-only 'phala status'). Next: --apply after the owner's go." ;;
  esac
  exit 0
fi

# ---- apply ----
NEXT_DRY="--dry-run"; [ "$STAGE" = 1 ] && NEXT_DRY="--stage1"; [ "$STAGE" = 2 ] && NEXT_DRY="--books"
[ -f "$STAMP" ] && [ "$(cat "$STAMP")" = "$DIGEST_ALL" ] || die "no passing dry run for these inputs: run $NEXT_DRY first and read the plan"
LOG="$LOG_DIR/deploy-$($DATE -u +%Y%m%dT%H%M%SZ).log"
: > "$LOG"
if [ "$STAGE" = 2 ]; then
  J="$(phala cvms get "$NAME" --json 2>> "$LOG")" || die "no CVM named $NAME: --books-apply only reseals the stage 1 CVM (log: $LOG)"
  NOW_HASH="$(printf '%s' "$J" | $JQ -r '.compose_hash // empty' 2>/dev/null || true)"
  [ -n "$NOW_HASH" ] && [ "$NOW_HASH" = "$REC_HASH" ] || die "CVM $NAME reports compose hash '${NOW_HASH:-none}', the stage 1 record '$REC_HASH': the books were opened for that build (nothing sent)"
  say "resealing $NAME with the books env (log: $LOG)"
else
  if phala cvms get "$NAME" --json >> "$LOG" 2>&1; then
    die "a CVM named $NAME already exists: this script only creates (owner: --teardown, or set PHALA_CVM_NAME)"
  fi
  say "deploying $NAME (log: $LOG)"
  phala deploy -c "$CVM_COMPOSE" -n "$NAME" -t "$INSTANCE" --disk-size "$DISK" --no-public-logs --secure-time --wait >> "$LOG" 2>&1 \
    || die "phala deploy failed (log: $LOG)"
fi
ENC="$(phala envs encrypt "$NAME" -n -e "$SEALED" 2>> "$LOG")" || die "phala envs encrypt failed (log: $LOG)"
printf '%s' "$ENC" | $GREP -Eq '^[0-9a-fA-F]+$' || die "phala envs encrypt returned no hex (log: $LOG)"
phala envs update "$NAME" --encrypted-env "$ENC" >> "$LOG" 2>&1 || die "phala envs update failed (log: $LOG)"
ENC=""
say "sealed env pushed (encrypted to the CVM)"
if [ "$STAGE" = 2 ]; then
  phala cvms restart "$NAME" >> "$LOG" 2>&1 || die "phala cvms restart failed (log: $LOG; the new env is pushed, restart it from the dashboard)"
  say "CVM restarted with the books env"
fi

BOOK_WANT="$(env_get STATEMENTS_BOOK_ID "$SEALED" | tr 'A-F' 'a-f')"
WEEKLY_WANT="$(env_get STATEMENTS_WEEKLY_BOOK_ID "$SEALED" | tr 'A-F' 'a-f')"
i=0; URL=""; SURL=""; CVM_HASH=""; GOT_HASH=""; GOT_VER=""; GOT_BOOK=""; GOT_WEEKLY=""
while [ "$i" -lt "$TRIES" ]; do
  i=$((i + 1))
  J="$(phala cvms get "$NAME" --json 2>> "$LOG" || true)"
  URL="$(gw_url "$J" "$ENCLAVE_PORT")"
  SURL="$(gw_url "$J" "$STATEMENTS_PORT")"
  CVM_HASH="$(printf '%s' "$J" | $JQ -r '.compose_hash // empty' 2>/dev/null || true)"
  if [ -n "$URL" ] && [ -n "$SURL" ] && [ -n "$CVM_HASH" ]; then
    H="$("$CURL" -fsS --max-time 10 "$URL/v1/health" 2>> "$LOG" || true)"
    GOT_HASH="$(printf '%s' "$H" | $JQ -r '.composeHash // empty' 2>/dev/null || true)"
    GOT_VER="$(printf '%s' "$H" | $JQ -r '.version // empty' 2>/dev/null || true)"
    if [ "$STAGE" = 1 ]; then
      [ "$GOT_HASH" = "$CVM_HASH" ] && [ "$GOT_VER" = "$VERSION" ] && break
    else
      S="$("$CURL" -fsS --max-time 10 "$SURL/v1/epochs/latest" 2>> "$LOG" || true)"
      GOT_BOOK="$(printf '%s' "$S" | $JQ -r '.bookId // empty' 2>/dev/null | tr 'A-F' 'a-f' || true)"
      if [ "$STAGE" = 2 ]; then
        W="$("$CURL" -fsS --max-time 10 "$SURL/v1/weekly/epochs/latest" 2>> "$LOG" || true)"
        GOT_WEEKLY="$(printf '%s' "$W" | $JQ -r '.bookId // empty' 2>/dev/null | tr 'A-F' 'a-f' || true)"
      fi
      [ "$GOT_HASH" = "$CVM_HASH" ] && [ "$GOT_VER" = "$VERSION" ] && [ "$GOT_BOOK" = "$BOOK_WANT" ] \
        && { [ "$STAGE" != 2 ] || [ "$GOT_WEEKLY" = "$WEEKLY_WANT" ]; } && break
    fi
  fi
  [ "$i" -lt "$TRIES" ] && sleep "$NAP"
done
[ -n "$URL" ] || die "no gateway URL for port $ENCLAVE_PORT (enclave api) from cvms get after $TRIES tries (log: $LOG)"
[ -n "$SURL" ] || die "no gateway URL for port $STATEMENTS_PORT (statements) from cvms get after $TRIES tries (log: $LOG)"
if [ "$GOT_HASH" != "$CVM_HASH" ] || [ "$GOT_VER" != "$VERSION" ]; then
  die "health mismatch at $URL/v1/health: composeHash '${GOT_HASH:-none}' vs CVM '${CVM_HASH:-none}', version '${GOT_VER:-none}' vs '$VERSION' (the CVM is up; owner: --teardown if it stays wrong)"
fi
if [ "$STAGE" != 1 ] && [ "$GOT_BOOK" != "$BOOK_WANT" ]; then
  die "statements health mismatch at $SURL/v1/epochs/latest: bookId '${GOT_BOOK:-none}' vs the sealed STATEMENTS_BOOK_ID (the CVM is up; owner: --teardown if it stays wrong)"
fi
if [ "$STAGE" = 2 ] && [ "$GOT_WEEKLY" != "$WEEKLY_WANT" ]; then
  die "statements health mismatch at $SURL/v1/weekly/epochs/latest: bookId '${GOT_WEEKLY:-none}' vs the sealed STATEMENTS_WEEKLY_BOOK_ID (the CVM is up)"
fi
if [ "$STAGE" = 2 ] && [ "$CVM_HASH" != "$REC_HASH" ]; then
  die "CVM $NAME now reports compose hash $CVM_HASH, the books were opened for $REC_HASH"
fi
REPORTER=""
if [ "$STAGE" = 1 ]; then
  # the reporter's one public line (statements/main.ts); read-only, the owner's logged-in CLI. The restart loop
  # repeats it: every copy must name the same address.
  i=0; RC="${PHALA_REPORTER_CONTAINER:-reporter}"
  while [ "$i" -lt "$TRIES" ]; do
    i=$((i + 1))
    L="$(phala cvms logs "$NAME" --container "$RC" --tail 2000 2>> "$LOG" || true)"
    # the container name is the compose service's on dstack; if it is named otherwise, read every container's log
    printf '%s' "$L" | $GREP -q 'statements reporter=0x' || L="$(phala cvms logs "$NAME" --tail 2000 2>> "$LOG" || true)"
    ADDRS="$(printf '%s\n' "$L" | $SED -n 's/.*statements reporter=\(0x[0-9a-fA-F]\{40\}\).*/\1/p' | $SORT -u)"
    n="$(printf '%s' "$ADDRS" | $GREP -c . || true)"
    if [ "$n" -gt 1 ]; then die "the CVM logs name $n different reporter addresses (log: $LOG)"; fi
    if [ "$n" = 1 ]; then REPORTER="$ADDRS"; break; fi
    [ "$i" -lt "$TRIES" ] && sleep "$NAP"
  done
  L=""
  [ -n "$REPORTER" ] || die "no 'statements reporter=' line in the CVM logs after $TRIES tries (the CVM is up; read it in the Phala dashboard logs of the reporter container, log: $LOG)"
  printf '%s' "$CVM_HASH" | $GREP -Eq '^[0-9a-f]{64}$' || die "compose hash '$CVM_HASH' is not 64 lower-case hex (the books' attestation)"
fi
ATT="$OUT_DIR/attestation.json"
phala cvms attestation "$NAME" --json > "$ATT" 2>> "$LOG" || die "phala cvms attestation failed (log: $LOG)"
$GREP -qF "$CVM_HASH" "$ATT" || die "attestation $ATT does not name compose hash $CVM_HASH"
AT="$($DATE -u +%Y-%m-%dT%H:%M:%SZ)"
if [ "$STAGE" = 2 ]; then
  $JQ --arg b "$BOOK_WANT" --arg w "$WEEKLY_WANT" --arg at "$AT" '. + {stage:2, bookId:$b, weeklyBookId:$w, booksAt:$at}' \
    "$ENCLAVE_REC" > "$ENCLAVE_REC.tmp.$$" || die "could not update $ENCLAVE_REC"
else
  $JQ -n --arg url "$URL" --arg surl "$SURL" --arg ch "$CVM_HASH" --arg v "$VERSION" --arg name "$NAME" --arg img "$REPO@sha256:$DIGEST" \
    --arg cs "$COMPOSE_SHA" --arg cli "phala@$PHALA_PIN" --arg at "$AT" --argjson chain "$CHAIN" \
    '{chainId:$chain, cvm:$name, url:$url, enclaveUrl:$url, statementsUrl:$surl, composeHash:$ch, version:$v, image:$img, composeFileSha256:$cs, cli:$cli, instance:"'"$INSTANCE"'", deployedAt:$at}' \
    > "$ENCLAVE_REC.tmp.$$"
  if [ "$STAGE" = 1 ]; then
    $JQ --arg r "$REPORTER" '. + {stage:1, reporter:$r}' "$ENCLAVE_REC.tmp.$$" > "$ENCLAVE_REC.tmp2.$$"
    mv "$ENCLAVE_REC.tmp2.$$" "$ENCLAVE_REC.tmp.$$"
  fi
fi
chmod 644 "$ENCLAVE_REC.tmp.$$"
mv "$ENCLAVE_REC.tmp.$$" "$ENCLAVE_REC"
say "enclave live: $URL (composeHash $CVM_HASH, version $VERSION, attestation $ATT)"
if [ "$STAGE" = 1 ]; then
  say "statements waits for its books at $SURL (stage 1: the reporter refuses until --books)"
  say "STAGE1 reporter=$REPORTER composeHash=$CVM_HASH"
  say "wrote $ENCLAVE_REC. Next, the Safe opens both books (signers 1 and 2, on the owner's Mac):"
  say "  /bin/bash ~/Documents/GitHub/Subrosa/docs/launch/owner/04-safe-books.sh $REPORTER $CVM_HASH"
  say "then: book-env.sh $CHAIN <rpcUrl>, phala-deploy.sh --books, phala-deploy.sh --books-apply"
  exit 0
fi
say "statements live: $SURL (book $BOOK_WANT)"
[ "$STAGE" != 2 ] || say "weekly live: $SURL/v1/weekly (book $WEEKLY_WANT)"
say "wrote $ENCLAVE_REC. Next: render and install the api host Caddy (app/hosting/render-api-caddy.sh), then the bot and site env (app/scripts/deploy/README.md)."
