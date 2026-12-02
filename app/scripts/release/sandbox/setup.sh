#!/bin/bash
# Runs as root INSIDE the sandbox container: builds a stand-in box with the real runner, wrappers, sudoers and unit,
# local bare repos for private, public and queue, throwaway keys, and the fake GitHub/Telegram endpoint.
# Mounts (read-only): /src runner worktree, /seed/private private repo, /seed/docs docs, /seed/public.git public
# mirror, /seed/allowed_signers owner public keys. Env: SYNC_PUBLIC_NAME, SYNC_PUBLIC_EMAIL, PORT.
set -euo pipefail
umask 022
R=/src/app/scripts/release
H=/var/lib/subrosa-release
PORT=${PORT:-48810}
# the path's owner segment becomes a derived forbidden word in sync-public, so this file never spells it whole
# (the private tree carries this file, and the sandbox's own publish step scans it); older trees spell the earlier
# segment whole, so it changed too
PRIV=/srv/$(printf 'zz%s' sbxowner)/subrosa-backend.git
PUB=/srv/zzpubowner/subrosa.git
git config --global safe.directory '*'      # root only, for the read-only seeds owned by the host user

useradd -r -m -d $H -s /bin/bash subrosa-release
useradd -m -s /bin/bash subrosa-ops
install -d -m 0755 /opt/subrosa-release /etc/subrosa-release
install -m 0755 $R/release.py /opt/subrosa-release/release.py
install -m 0755 $R/sbin/common.sh /usr/local/sbin/subrosa-release-common.sh
for f in $R/sbin/subrosa-release-*; do install -m 0755 "$f" /usr/local/sbin/; done
visudo -cf $R/sudoers/subrosa-release
install -m 0440 $R/sudoers/subrosa-release /etc/sudoers.d/subrosa-release
visudo -c

# remotes (stand-ins for GitHub; owned by the release user like a deploy key's write access)
mkdir -p "$(dirname $PRIV)" "$(dirname $PUB)" /srv/queue
git clone -q --bare --single-branch --branch main /seed/private $PRIV
git clone -q --bare --single-branch --branch main /seed/public.git $PUB
git init -q --bare $H/queue.git
git -C $H/queue.git fetch -q /seed/private tu-queue-final:tu-queue-final
for r in $PRIV $PUB; do cat > $r/hooks/pre-receive <<'HOOK'
#!/bin/bash
# sandbox failure switches: reject-all (any push) or reject-reverts (a push whose tip is a Revert commit)
d=$(cd "$(dirname "$0")/.." && pwd)
while read -r old new ref; do
  [ -e "$d/reject-all" ] && { echo "sandbox: push rejected (reject-all)"; exit 1; }
  if [ -e "$d/reject-reverts" ] && git -C "$d" log -1 --format=%s "$new" | grep -q '^Revert "'; then echo "sandbox: revert rejected"; exit 1; fi
done
exit 0
HOOK
chmod +x $r/hooks/pre-receive; done
chown -R subrosa-release: "$(dirname $PRIV)" "$(dirname $PUB)" $H/queue.git

# The runner's git identity is random and written nowhere in the repo: sync-public.py forbids every committer name
# and email of the history inside public files, so a fixed name such as "Release Runner" refused the first public copy
# (the token-ca script mentions "the release runner"). The box installer must do the same.
RID="rr-$(head -c 6 /dev/urandom | od -An -tx1 | tr -d ' \n')"
# release user: throwaway keys (never a real one), git identity, signing, allowed signers
sudo -u subrosa-release bash -s <<EOS
set -e; umask 022; cd $H; mkdir -p .ssh state notes posters sync; chmod 700 .ssh
ssh-keygen -q -t ed25519 -N '' -C runner-signing-sandbox -f .ssh/runner_signing
ssh-keygen -q -t ed25519 -N '' -C public-signing-sandbox -f .ssh/public_signing
cp /seed/allowed_signers .ssh/allowed_signers
echo "$RID@release.invalid \$(cat .ssh/runner_signing.pub)" >> .ssh/allowed_signers
echo "${SYNC_PUBLIC_EMAIL} \$(cat .ssh/public_signing.pub)" > .ssh/allowed_signers_public
git config --global user.name $RID
git config --global user.email $RID@release.invalid
git config --global gpg.format ssh
git config --global user.signingkey $H/.ssh/runner_signing
git config --global commit.gpgsign true
git config --global gpg.ssh.allowedSignersFile $H/.ssh/allowed_signers
mkdir -p .bun/bin .foundry/bin && cp /opt/bun/bin/bun .bun/bin/bun && cp /opt/foundry/bin/* .foundry/bin/
git clone -q $PRIV backend
git clone -q --bare $PUB public-mirror.git
cp /seed/docs/tech-updates/live-launch/TU*.md notes/
cp /seed/docs/marketing/posters/updates/update-*.png posters/
# the Telegram set (no update number) the announcer prefers; GitHub Releases keep the numbered set above
if [ -d /seed/docs/marketing/posters/updates-telegram ]; then mkdir -p posters/telegram && cp /seed/docs/marketing/posters/updates-telegram/update-*.png posters/telegram/; fi
cp /seed/docs/sync/public-state.json /seed/docs/sync/public-state.json.map.jsonl /seed/docs/sync/forbidden.txt sync/
[ -f /seed/docs/sync/scrub.json ] && cp /seed/docs/sync/scrub.json sync/ || true
EOS
cat > /etc/subrosa-release/sync.env <<EOF2
SYNC_PUBLIC_NAME=${SYNC_PUBLIC_NAME}
SYNC_PUBLIC_EMAIL=${SYNC_PUBLIC_EMAIL}
SYNC_SIGNING_KEY=$H/.ssh/public_signing
SYNC_FORBIDDEN_FILE=$H/sync/forbidden.txt
SYNC_STATE=$H/sync/public-state.json
SYNC_SCRUB_FILE=$H/sync/scrub.json
EOF2
sed -e "s|^PRIVATE_REMOTE=.*|PRIVATE_REMOTE=$PRIV|" -e "s|^PUBLIC_REMOTE=.*|PUBLIC_REMOTE=$PUB|" \
    -e "s|^GH_API=.*|GH_API=http://127.0.0.1:$PORT|" -e "s|^GH_UPLOADS=.*|GH_UPLOADS=http://127.0.0.1:$PORT|" \
    -e "s|^TG_API=.*|TG_API=http://127.0.0.1:$PORT|" -e "s|^GH_REPO=.*|GH_REPO=sandbox/subrosa|" \
    -e "s|^SANDBOX=.*|SANDBOX=1|" -e "s|^PG_BIN=.*|PG_BIN=$(ls -d /usr/lib/postgresql/*/bin | tail -1)|" $R/paths.conf.example > /etc/subrosa-release/paths.conf
# the publish step runs this worktree's sync-public.py (the seed's private main may not have it yet; sandbox only)
echo "SYNC_SCRIPT=/src/.github/scripts/sync/sync-public.py" >> /etc/subrosa-release/paths.conf
# the public gate: a stand-in here (the full ci-local on every public pass would take hours in the container); the
# real gate (the tip's own ci-local.sh) and its hold path are proved by test_release.py PublicGate
echo "PUBLIC_GATE=/bin/sh -c 'echo ci-local: all steps passed'" >> /etc/subrosa-release/paths.conf
# the enclave batch (D86) needs Phala and GitHub Actions: off here; its windows, skips, holds and upgrade path are
# proved by test_release.py EnclaveBatch, the wrapper by test_wrappers.py and phala-deploy.sh --upgrade by its stub test
echo "ENCLAVE_BATCH=0" >> /etc/subrosa-release/paths.conf
printf 'GH_TOKEN=sandbox-gh-token\nTG_TOKEN=sandbox-tg-token\nTG_CHAT=-1000000000001\n' > /etc/subrosa-release/env
chmod 0600 /etc/subrosa-release/env
nohup python3 $R/sandbox/fake-endpoints.py $PORT sandbox-gh-token sandbox-tg-token >/var/log/fake-endpoints.log 2>&1 &
sleep 1
echo "setup: ok ($(lsb_release -ds), $(sudo --version | head -1), bun $($H/.bun/bin/bun --version))"
