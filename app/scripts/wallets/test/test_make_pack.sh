#!/bin/bash
# Board line 50: make-pack.sh in a throwaway HOME with test passwords piped in. Proves: one 600 keystore per role in a
# 700 dir, stdout carries only role and address, no password or 32-byte hex value in stdout, stderr, the summary, the
# Safe owners list, the address files or the PDF text; only --save-password roles get a password file; the gas table is
# count x fork-run gas x price x margin; a re-run keeps every keystore; doctor.sh mainnet reads the pack. No chain is
# touched (the doctor's RPC is unreachable on purpose). /bin/bash 3.2.
set -eu
T_DIR="$(cd "$(dirname "$0")" && pwd -P)"
W_DIR="$(cd "$T_DIR/.." && pwd -P)"
ROOT="$(cd "$W_DIR/../../.." && pwd -P)"
REAL_CAST="$HOME/.foundry/bin/cast"
TNAME="$(basename "$0" .sh)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/subrosa-$TNAME.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
fail() { printf 'FAIL %s: %s\n' "$TNAME" "$*"; exit 1; }
ok() { printf 'ok   %s: %s\n' "$TNAME" "$*"; }
# mode_of <path>: octal permission bits. GNU/uutils stat -c first: on Linux "stat -f" means file system status and
# prints a block of text before failing, so trying the macOS form first leaks that text into the value.
mode_of() { stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"; }

TH="$WORK/home"; mkdir -p "$TH/.foundry/bin"; ln -s "$REAL_CAST" "$TH/.foundry/bin/cast"
KS="$TH/.subrosa/mainnet-keystores"; OUT="$WORK/pack"
ROLES="deployer safe-signer-1 safe-signer-2 safe-signer-3 relayer ops treasury perks"
pw_of() { printf 'Tst-%s-pw-%s' "$1" "q7Zr2mXw"; }
# Feed: a too-short try and a mismatch for the deployer first (both retried), then each role twice.
{
  printf 'short\nshort\n'
  printf '%s\n%s\n' "$(pw_of deployer)" "$(pw_of deployer)x"
  for r in $ROLES; do printf '%s\n%s\n' "$(pw_of "$r")" "$(pw_of "$r")"; done
} > "$WORK/feed"
FORK_FILE="$WORK/fork.md"
cat > "$FORK_FILE" <<'EOF'
| Step | Tx | Gas | Result |
|---|---|---|---|
| deploy.sh (repo script, whole contract set) | - | 10000000 | pass |
| Safe batch: queueAsset USDC 0x1 | `aa` | 100000 | pass |
| Safe batch: openBook subrosa-receipts-v1 | `bb` | 100000 | pass |
EOF
run_pack() { # run_pack <stdin file> <args...>
  local f="$1"; shift
  HOME="$TH" SUBROSA_PDF="${SUBROSA_PDF:-auto}" /bin/bash "$W_DIR/make-pack.sh" --out "$OUT" "$@" \
    < "$f" > "$WORK/stdout" 2> "$WORK/stderr"
}

run_pack "$WORK/feed" --gas-gwei 1 --margin 1 --floor 0 --save-password relayer --fork-run "$FORK_FILE" \
  || fail "make-pack failed: $(cat "$WORK/stderr")"
ok "pack made from piped passwords (a short and a mismatched entry were retried)"

# Keystores, modes, password files.
[ "$(mode_of "$KS")" = "700" ] || fail "keystore dir mode"
for r in $ROLES; do
  [ -f "$KS/subrosa-mainnet-$r" ] || fail "no keystore for $r"
  [ "$(mode_of "$KS/subrosa-mainnet-$r")" = "600" ] || fail "$r keystore mode"
done
ls "$KS" | grep '\.password$' > "$WORK/pwfiles" || true
[ "$(cat "$WORK/pwfiles")" = "subrosa-mainnet-relayer.password" ] || fail "password files: $(cat "$WORK/pwfiles")"
[ "$(mode_of "$KS/subrosa-mainnet-relayer.password")" = "600" ] || fail "relayer password file mode"
ok "8 keystores mode 600 in a 700 dir; only the relayer (asked for) has a password file"

# stdout: header, one "role 0x..." line per role, then paths. Nothing else.
for r in $ROLES; do
  [ "$(grep -cE "^$r 0x[0-9a-fA-F]{40}\$" "$WORK/stdout")" = "1" ] || fail "no address line for $r"
done
grep -vE '^(Subrosa mainnet wallets \(chain 99901\)\. Keystores: .*|[a-z0-9-]+ 0x[0-9a-fA-F]{40}|Wrote \(public addresses only\):|  /.*|  \(no PDF.*|Next: .*)$|^$' "$WORK/stdout" \
  && fail "unexpected stdout line"
ok "stdout is role and address lines plus paths"

# Each keystore opens with its test password to the printed address (test-only throwaway keys; nothing printed).
for r in $ROLES; do
  pf="$WORK/pf"; pw_of "$r" > "$pf"
  got="$(HOME="$TH" "$REAL_CAST" wallet address --keystore "$KS/subrosa-mainnet-$r" --password-file "$pf" 2>/dev/null)"
  want="$(grep -E "^$r " "$WORK/stdout" | awk '{print $2}')"
  [ "$(printf '%s' "$got" | tr 'A-F' 'a-f')" = "$(printf '%s' "$want" | tr 'A-F' 'a-f')" ] || fail "$r opens to a different address"
done
rm -f "$WORK/pf"
cmp -s <(HOME="$TH" pw_of relayer) "$KS/subrosa-mainnet-relayer.password" || fail "relayer password file differs"
ok "each keystore opens with its own password to the printed address"

# No secret anywhere the owner might share: stdout, stderr, every pack file, the PDF text, addresses.env.
PDF="$OUT/wallets.pdf"
: > "$WORK/pdf.txt"; : > "$WORK/pdf.raw"
if [ -f "$PDF" ]; then
  # The visible text, through macOS PDFKit, and the raw plus inflated streams (for the password scan).
  /usr/bin/osascript -l JavaScript -e 'ObjC.import("PDFKit"); function run(a) { return $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(a[0])).string.js }' \
    "$PDF" > "$WORK/pdf.txt" 2>/dev/null || fail "PDF text could not be read"
  dep="$(grep -E '^deployer ' "$WORK/stdout" | awk '{print $2}')"
  tr -d ' \n' < "$WORK/pdf.txt" | grep -qF "$dep" || fail "PDF text lacks the deployer address (extraction broken?)"
  python3 -I - "$PDF" > "$WORK/pdf.raw" <<'PY'
import re, sys, zlib
d = open(sys.argv[1], 'rb').read()
out = [d]
for m in re.finditer(rb'stream\r?\n(.*?)\r?\nendstream', d, re.S):
    try: out.append(zlib.decompress(m.group(1)))
    except Exception: pass
sys.stdout.write(b'\n'.join(out).decode('latin-1'))
PY
  ok "PDF made ($(wc -c < "$PDF" | tr -d ' ') bytes); its text holds the addresses"
else
  ok "no PDF converter here; markdown only"
fi
SCAN="$WORK/stdout $WORK/stderr $WORK/pdf.txt $KS/addresses.env"
for f in "$OUT"/*; do case "$f" in *.pdf) ;; *) SCAN="$SCAN $f" ;; esac; done
for r in $ROLES; do
  p="$(pw_of "$r")"
  for f in $SCAN "$WORK/pdf.raw"; do grep -qF -- "$p" "$f" && fail "the $r password appears in $(basename "$f")"; done
done
for f in $SCAN; do grep -qE '0x[0-9a-fA-F]{64}|(^|[^0-9a-fA-F])[0-9a-fA-F]{64}([^0-9a-fA-F]|$)' "$f" && fail "a 32-byte hex value appears in $(basename "$f")"; done
grep -qi 'private key' "$OUT/wallets.md" && fail "key wording in the summary"
for n in "$(id -un)" "$(git config --get user.name || true)"; do
  [ "${#n}" -ge 3 ] && grep -qiF -- "$n" "$OUT/wallets.md" && fail "the local user name appears in the summary"
done
ok "no password and no 32-byte hex value in stdout, stderr, $(ls "$OUT" | wc -l | tr -d ' ') pack files or the PDF; no names"

# Gas table: deployer = 1 x 10,000,000 + 1 x 46,730 (applyAsset, measured in the rehearsal) = 10,046,730 gas -> 0.0101 HYPE
# at 1 gwei, margin 1.
grep -qE '^\| deployer \| 0x[0-9a-fA-F]{40} \| .* \| 10046730 \| 0\.0101 \|$' "$OUT/wallets.md" || fail "deployer gas row: $(grep '^| deployer' "$OUT/wallets.md")"
grep -qE '^\| treasury \| 0x[0-9a-fA-F]{40} \| .* \| 0 \| 0 \|$' "$OUT/wallets.md" || fail "treasury should need 0"
grep -qE '^\| reporter \| printed by the enclave at first start \| .* \| 9217530 \| 0\.0093 \|$' "$OUT/wallets.md" \
  || fail "reporter row: $(grep '^| reporter' "$OUT/wallets.md")"
grep -q 'report not found' "$OUT/wallets.md" || fail "rows missing from the given fork file are not marked as recorded numbers"
# P-F-03: the relayer is funded for one full day at its ceilings: (600 + 300) Mgas from relayer.env.example = 0.9 HYPE.
P_M="$(grep -E '^RELAYER_GAS_PER_DAY_M=' "$ROOT/app/env/relayer.env.example" | cut -d= -f2)"
A_M="$(grep -E '^RELAYER_ALLOWANCE_GAS_PER_DAY_M=' "$ROOT/app/env/relayer.env.example" | cut -d= -f2)"
R_GAS=$(( (P_M + A_M) * 1000000 ))
R_HYPE="$(awk -v g="$R_GAS" 'BEGIN { printf "%.4f", g / 1e9 }')"
grep -qE "^\| relayer \| 0x[0-9a-fA-F]{40} \| .* \| $R_GAS \| $R_HYPE \|\$" "$OUT/wallets.md" \
  || fail "relayer row is not one day at the ceilings ($R_GAS gas, $R_HYPE HYPE): $(grep '^| relayer' "$OUT/wallets.md")"
grep -q 'funded for 1 full day(s) at its daily ceilings' "$OUT/wallets.md" || fail "the pack does not say how the relayer is sized"
ok "relayer funded for one full day at its pool + allowance ceilings ($R_GAS gas)"
ok "gas table: count x fork-run gas x price x margin, rounded up; reporter is a funding line only"

# Safe owners: the three signer addresses, threshold 2.
for r in safe-signer-1 safe-signer-2 safe-signer-3; do
  grep -qx "$(grep -E "^$r " "$WORK/stdout" | awk '{print $2}')" "$OUT/safe-owners.txt" || fail "$r not in safe-owners.txt"
done
grep -q 'threshold 2 of 3' "$OUT/safe-owners.txt" || fail "threshold"
ok "safe-owners.txt lists the three signers, 2 of 3"

# Re-run with no input: every keystore kept, same addresses, no prompt.
cp "$WORK/stdout" "$WORK/first"
: > "$WORK/empty"
SUBROSA_PDF=none run_pack "$WORK/empty" --gas-gwei 0.02 || fail "re-run failed: $(cat "$WORK/stderr")"
[ "$(grep -c '(kept, already made)' "$WORK/stdout")" = "8" ] || fail "re-run did not keep all 8"
for r in $ROLES; do
  [ "$(grep -E "^$r " "$WORK/first" | awk '{print $2}')" = "$(grep -E "^$r " "$WORK/stdout" | awk '{print $2}')" ] || fail "$r changed on re-run"
done
grep -qE '^\| deployer \| .* \| 0\.0020 \|$' "$OUT/wallets.md" || fail "floor not applied at 0.02 gwei: $(grep '^| deployer' "$OUT/wallets.md")"
ok "re-run keeps every keystore and address; the floor applies at a low price"

# Refusals.
SUBROSA_PDF=none run_pack "$WORK/empty" --gas-gwei 1 --save-password safe-signer-1 && fail "a Safe signer password file was allowed"
grep -q 'never written to disk' "$WORK/stderr" || fail "signer refusal not named"
SUBROSA_PDF=none run_pack "$WORK/empty" && fail "ran without --gas-gwei"
grep -q 'STOP: usage' "$WORK/stderr" || fail "usage not shown"
rm -f "$KS/subrosa-mainnet-perks"
SUBROSA_PDF=none run_pack "$WORK/empty" --gas-gwei 1 && fail "ran with no password on stdin"
grep -q 'no password given for perks' "$WORK/stderr" || fail "missing password not named: $(cat "$WORK/stderr")"
ok "refuses a Safe signer password file, a missing gas price, and an empty password"
printf '%s\n%s\n' "$(pw_of perks)" "$(pw_of perks)" > "$WORK/perks"
SUBROSA_PDF=none run_pack "$WORK/perks" --gas-gwei 1 || fail "remaking perks failed"
ok "a missing role is made alone on the next run"

# doctor.sh mainnet reads the pack (unreachable RPC: no chain touched).
HOME="$TH" /bin/bash "$ROOT/app/scripts/deploy/doctor.sh" mainnet http://127.0.0.1:1 > "$WORK/doctor.log" 2>&1 \
  || fail "doctor mainnet failed: $(cat "$WORK/doctor.log")"
grep -qE '== mainnet wallets \(chain [0-9]+\): 8 roles' "$WORK/doctor.log" || fail "doctor did not read the pack"
grep -q 'relayer 0x[0-9a-fA-F]*  address matches' "$WORK/doctor.log" || fail "relayer not opened: $(cat "$WORK/doctor.log")"
[ "$(grep -c 'opens at its prompt' "$WORK/doctor.log")" = "7" ] || fail "prompt-only roles not listed"
mv "$KS/subrosa-mainnet-safe-signer-3" "$WORK/moved"
HOME="$TH" /bin/bash "$ROOT/app/scripts/deploy/doctor.sh" mainnet http://127.0.0.1:1 > "$WORK/doctor.log" 2>&1 \
  || fail "a moved signer 3 failed the doctor"
grep -q 'WARN safe-signer-3: no keystore here' "$WORK/doctor.log" || fail "moved signer not warned"
mv "$WORK/moved" "$KS/subrosa-mainnet-safe-signer-3"
mv "$KS/subrosa-mainnet-relayer" "$WORK/relayer"
HOME="$TH" /bin/bash "$ROOT/app/scripts/deploy/doctor.sh" mainnet http://127.0.0.1:1 > "$WORK/doctor.log" 2>&1 \
  && fail "a missing relayer keystore passed"
grep -q 'FAIL relayer: no keystore' "$WORK/doctor.log" || fail "missing relayer not named"
grep -qE '0x[0-9a-fA-F]{64}' "$WORK/doctor.log" && fail "a 32-byte hex value in doctor output"
mv "$WORK/relayer" "$KS/subrosa-mainnet-relayer"
ok "doctor.sh mainnet: opens only saved-password roles, warns on a moved signer 2/3, fails on a missing bot keystore"
# The live Elysium set exists: no run without --rotation, nothing in it is touched; --rotation writes the pack dir only.
LIVE="$TH/.subrosa/elysium-mainnet-keystores"; mkdir -p "$LIVE"; printf 'stand-in, not a key\n' > "$LIVE/subrosa-elysium-deployer"
before="$(ls -l "$KS" | cksum)"; live_sum="$(cksum < "$LIVE/subrosa-elysium-deployer")"
SUBROSA_PDF=none run_pack "$WORK/empty" --gas-gwei 1 && fail "ran while the live Elysium set exists, without --rotation"
grep -q 'already exist in .*elysium-mainnet-keystores; nothing was made or changed' "$WORK/stderr" || fail "live-set refusal not said: $(cat "$WORK/stderr")"
[ "$(ls -l "$KS" | cksum)" = "$before" ] && [ "$(cksum < "$LIVE/subrosa-elysium-deployer")" = "$live_sum" ] && [ "$(ls "$LIVE")" = "subrosa-elysium-deployer" ] || fail "a refused run changed a keystore"
SUBROSA_PDF=none run_pack "$WORK/empty" --gas-gwei 1 --rotation || fail "--rotation re-run failed: $(cat "$WORK/stderr")"
[ "$(grep -c '(kept, already made)' "$WORK/stdout")" = "8" ] && [ "$(cksum < "$LIVE/subrosa-elysium-deployer")" = "$live_sum" ] && [ "$(ls "$LIVE")" = "subrosa-elysium-deployer" ] || fail "--rotation touched the live set or remade a keystore"
rm -rf "$LIVE"
ok "with the live Elysium set present: refused without --rotation (nothing changed); --rotation never writes the live set"
# Static: bash 3.2 only, absolute cast path, the password never on a command line, nothing signs or sends.
M="$W_DIR/make-pack.sh"
# make-pack.sh is an owner script for macOS: the /bin/bash version is checked there; on Linux (the release runner's
# box) the construct grep below still holds the 3.2 line.
if [ "$(uname -s)" = Darwin ]; then
  case "$(/bin/bash --version | head -1)" in *"version 3.2."*) ;; *) fail "/bin/bash is not 3.2" ;; esac
fi
if grep -nE '(^|[^[:alnum:]_])(mapfile|readarray|declare -A|local -A|declare -n|local -n|coproc)([^[:alnum:]_]|$)|\$\{[A-Za-z_][A-Za-z0-9_]*(,,|\^\^)|\|&|&>>|\$\{[A-Za-z_]+\[@\]\}' "$M" "$0" | grep -vE ':[[:space:]]*#|grep -nE'; then
  fail "a construct bash 3.2 lacks"
fi
head -1 "$M" | grep -q '^#!/bin/bash$' && grep -q '^set -eu' "$M" && grep -q '^CAST="$HOME/.foundry/bin/cast"$' "$M" || fail "shebang, set -eu or cast path"
grep -q 'mkdir -p "$KSDIR" "$OUT"' "$M" || fail "outputs not made with mkdir -p"
grep -nE -- '--unsafe-password|--private-key|decrypt-keystore|wallet (sign|export|private-key)|cast send|--broadcast|(cast|"\$CAST") (publish|rpc|balance|chain-id)' "$M" && fail "make-pack can pass a secret on argv, read a key, or touch a chain"
grep -c 'CAST_PASSWORD="$PW"' "$M" | grep -qx 1 || fail "the password reaches cast other than through one CAST_PASSWORD call"
ok "bash 3.2 clean, ~/.foundry/bin/cast, password only via CAST_PASSWORD, no sign/send/chain read"

# The plan's recorded numbers still equal the private fork run report, when it is on this machine.
REAL_FORK="$(ls "$ROOT/../docs/fork-run/" 2>/dev/null | grep -E '^fork-run-[0-9-]+\.md$' | sort | tail -1 || true)"
if [ -n "$REAL_FORK" ]; then
  SUBROSA_PDF=none run_pack "$WORK/empty" --gas-gwei 1 || fail "pack with the real fork run failed"
  grep -q 'report not found' "$OUT/wallets.md" && fail "a plan label is missing from $REAL_FORK: $(grep 'report not found' "$OUT/wallets.md")"
  while IFS='|' read -r role count label fb what; do
    case "$role" in ''|'#'*) continue ;; esac
    case "$label" in est:*) continue ;; esac
    grep -qF -- "- $role: $what, $count x $fb gas (fork run: $label)" "$OUT/wallets.md" || fail "plan fallback for '$label' differs from $REAL_FORK"
  done < "$W_DIR/gas-plan.txt"
  ok "every fork-run label is found in $REAL_FORK and its recorded fallback equals the report"
else
  ok "private fork run report not on this machine; drift check skipped"
fi
printf 'PASS %s\n' "$TNAME"
