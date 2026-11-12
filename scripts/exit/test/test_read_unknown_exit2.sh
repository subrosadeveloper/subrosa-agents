#!/bin/bash
# r3-r3_web_exit-01: every read in exit.sh is value / none / unknown. A world where everything is empty prints
# "nothing left" and exits 0; then an RPC error injected into each kind of read (rd, rd_uint, rd_addr through the
# flaky RPC; api through the venue mock answering 429 / 5xx) must end the run with "could not check ..., run again",
# exit 2, and never "nothing left" or "ok: no vaults".
. "$(cd "$(dirname "$0")" && pwd -P)/helpers.sh"
setup_local
M0="$(master_addr 0)"
V0="$(open_vault "$M0" unk0)"
send_as "$M0" "$V0" 'revoke()' || fail "revoke"
STUB="$("$CAST" to-check-sum-address "0x$(openssl rand -hex 20)")"
"$CAST" rpc anvil_setCode "$STUB" 0x600060005260206000f3 --rpc-url "$RPC" >/dev/null
start_mock '{"hl":{},"arcus":{},"lighter":{}}'
DEST="$(new_actor)"
VFLAGS="$(venue_flags) --lighter-contract $STUB"
REAL_RPC="$RPC"

# shellcheck disable=SC2086
rc=0; run_exit "$WORK/base" "" --to "$DEST" --index 0 --vault "$V0" $VFLAGS || rc=$?
[ "$rc" = 0 ] && grep -q '^nothing left$' "$WORK/base" || fail "control run (all empty) should say nothing left, exit 0 (got $rc): $(cat "$WORK/base")"
ok "control: an empty world prints nothing left, exit 0"

FLAKY_PID=""
stop_flaky() { if [ -n "$FLAKY_PID" ]; then kill "$FLAKY_PID" 2>/dev/null || true; wait "$FLAKY_PID" 2>/dev/null || true; FLAKY_PID=""; fi; }
f_cleanup() { stop_flaky; x_cleanup; }
trap f_cleanup EXIT
start_flaky() { # <selectors>
  local fp i=0; fp="$(free_port)"
  UPSTREAM="$REAL_RPC" FAIL_SEL="$1" "$BUN" "$X_TEST/rpc-flaky.ts" "$fp" > "$WORK/flaky.log" 2>&1 &
  FLAKY_PID=$!; FLAKY="http://127.0.0.1:$fp"
  while ! curl -s "$FLAKY/failed" >/dev/null 2>&1; do i=$((i + 1)); [ $i -lt 60 ] || fail "rpc proxy did not start"; sleep 0.25; done
}
expect_unknown() { # <label> <out> <rc> <what grep>
  [ "$3" = 2 ] || fail "$1: exit $3, not 2: $(cat "$2")"
  grep -q "nothing left" "$2" && fail "$1: claims nothing left: $(cat "$2")"
  grep -q "ok:   no vaults" "$2" && fail "$1: claims no vaults: $(cat "$2")"
  grep -qi "could not check.*$4.*run again" "$2" || fail "$1: no 'could not check $4 ..., run again': $(cat "$2")"
  ok "$1: exit 2, 'could not check $4 ..., run again', never 'nothing left'"
}
rpc_case() { # <label> <signature> <what grep>
  local rc=0
  start_flaky "$("$CAST" sig "$2")"
  # shellcheck disable=SC2086
  RPC="$FLAKY" run_exit "$WORK/$1" "" --to "$DEST" --index 0 --vault "$V0" $VFLAGS || rc=$?
  stop_flaky
  expect_unknown "$1" "$WORK/$1" "$rc" "$3"
}
rpc_case rd_addr-ownerOf 'ownerOf(address)' "whether $V0 is a vault"
rpc_case rd_addr-registry 'registry()' "the token registry"
rpc_case rd_addr-policy 'policy()' "the agent of vault"
rpc_case rd-decimals 'decimals()' "token .*decimals"
rpc_case rd_uint-balanceOf 'balanceOf(address)' "token .*balanceOf"
rpc_case rd_uint-pending 'getPendingBalance(address,uint16)' "the Lighter pending balance"

api_case() { # <label> <path> <status> <what grep>
  local rc=0
  curl -s -X POST -d "{\"fail\":{\"$2\":$3}}" "$MOCK/control" >/dev/null
  # shellcheck disable=SC2086
  run_exit "$WORK/$1" "" --to "$DEST" --index 0 --vault "$V0" $VFLAGS || rc=$?
  curl -s -X POST -d '{"fail":{}}' "$MOCK/control" >/dev/null
  expect_unknown "$1" "$WORK/$1" "$rc" "$4"
}
api_case api-hyperliquid-429 /info 429 "the hyperliquid account"
api_case api-arcus-500 /v1/account 500 "arcus sub-account 0"
api_case api-lighter-429 /api/v1/account 429 "the lighter account"
api_case api-lighter-503 /api/v1/account 503 "the lighter account"
pass
