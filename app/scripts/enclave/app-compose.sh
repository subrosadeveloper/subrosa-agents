#!/bin/bash
# Writes app/app-compose.json, the file dstack measures: the app manifest with app/compose.yaml embedded byte for
# byte. The compose hash is the sha256 of this file's bytes. macOS bash 3.2 safe.
#   bash app/scripts/enclave/app-compose.sh           write the file, print the compose hash
#   bash app/scripts/enclave/app-compose.sh --check   fail if the committed file is not what compose.yaml gives now
#   bash app/scripts/enclave/app-compose.sh --hash    print the hash compose.yaml gives now (writes nothing)
set -eu
. "$(dirname "$0")/lib.sh"
OUT="$ROOT/app/app-compose.json"
TMP="$(mktemp)"; trap 'rm -f "$TMP"' EXIT
python3 -I - "$COMPOSE" > "$TMP" <<'PY'
import json, re, sys
compose = open(sys.argv[1], encoding="utf-8").read()
# the env keys the compose file forwards (${KEY:-default}); the only ones the host may set
allowed = sorted(set(re.findall(r"\$\{([A-Z0-9_]+)(?::-[^}]*)?\}", compose)))
manifest = {
    "manifest_version": 2,
    "name": "subrosa-enclave",
    "runner": "docker-compose",
    "docker_compose_file": compose,
    "kms_enabled": True,
    "gateway_enabled": True,
    "key_provider": "kms",
    "public_logs": False,
    "public_sysinfo": True,
    "public_tcbinfo": True,
    "allowed_envs": allowed,
    "no_instance_id": False,
    "secure_time": True,
}
sys.stdout.write(json.dumps(manifest, separators=(",", ":"), ensure_ascii=False))
PY
HASH="$(sha256_file "$TMP")"
case "${1:-}" in
  --hash) echo "$HASH";;
  --check)
    [ -f "$OUT" ] || die "app/app-compose.json is missing (run app/scripts/enclave/app-compose.sh)"
    cmp -s "$TMP" "$OUT" || die "app/app-compose.json is stale: compose.yaml changed (run app/scripts/enclave/app-compose.sh and commit)"
    echo "$HASH";;
  "") mkdir -p "$(dirname "$OUT")"; cp "$TMP" "$OUT"; chmod 644 "$OUT"; echo "$HASH";;
  *) die "unknown option $1";;
esac
