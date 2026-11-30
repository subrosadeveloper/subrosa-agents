#!/bin/bash
# Owner script: saves the Vercel token the release runner reads to see "frontend live" (the production deployment of
# the landed sha is READY). Writes /etc/subrosa-release/vercel-token (root:root 0600, one line VERCEL_TOKEN=...).
# The token is typed at a HIDDEN prompt on the server: never echoed, logged, put on a command line or sent anywhere
# but that file. Make it at vercel.com > Account Settings > Tokens, scoped to the team that owns the site project, with
# the shortest expiry you are happy to renew; the runner only reads deployments with it.
# Run in your own Terminal app (macOS bash 3.2):
#   SUBROSA_SSH=<the server's root ssh alias> bash app/hosting/owner/save-vercel-read-token.sh
# Paste the output back, never the token.
set -eu
HOST="${SUBROSA_SSH:-}"
case "$HOST" in *[!A-Za-z0-9@._-]*|'') echo "set SUBROSA_SSH to the server's root ssh alias (letters, digits, @ . _ -)" >&2; exit 2;; esac
ssh -t "$HOST" 'set -eu
umask 077
[ "$(id -u)" = 0 ] || { echo "run this as root on the server (the ssh alias logs in as root)"; exit 1; }
mkdir -p /etc/subrosa-release
read -rsp "Vercel token (read by the release runner only; input hidden): " V; echo
case "$V" in
  "") echo "empty token, nothing written"; exit 1;;
  *[!A-Za-z0-9_-]*) unset V; echo "that does not look like a Vercel token (letters, digits, - and _ only), nothing written"; exit 1;;
esac
F=/etc/subrosa-release/vercel-token.new
printf "VERCEL_TOKEN=%s\n" "$V" > "$F"
unset V
chown root:root "$F"; chmod 600 "$F"; mv "$F" /etc/subrosa-release/vercel-token
stat -c "%U:%G %a %s bytes" /etc/subrosa-release/vercel-token
echo saved
if [ -x /usr/local/sbin/subrosa-release-vercel ]; then
  /usr/local/sbin/subrosa-release-vercel --check || echo "saved, but the check failed: is VERCEL_TEAM set in /etc/subrosa-release/paths.conf and the token scoped to that team?"
else
  echo "the wrapper is not installed yet; the lead checks it after installing: sudo /usr/local/sbin/subrosa-release-vercel --check"
fi'
