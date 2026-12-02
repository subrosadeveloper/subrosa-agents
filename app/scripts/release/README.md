# Release runner (tech updates, one per hour)

Ported from the Plynth VPS runner (skills repo `examples/crypto-tech-updates/vps-runner-plynth-example`) to Subrosa's
layout. Nothing here is installed or armed; see "Installing on the box" below.

| File | What it is |
|---|---|
| `release.py` | the state machine: `tick` (one pass), `status`, `init`, `set-times`, `hold`, `resume`, `resolve` |
| `paths.conf.example` | `/etc/subrosa-release/paths.conf` (no secrets) |
| `needs.json` | declared dependencies from RELEASE-ORDER-ELYSIUM.md; same-file needs are derived by `init` |
| `sbin/` | root wrappers in `/usr/local/sbin`: `-status`, `-hold`, `-resume`, `-resolve`, `-move-launch`, `-pause [REASON]`, `-schedule-post [post]` (ops), `-notify`, `-ghrelease`, `-announce` (runner, stdin only, read the root-only tokens; `-announce` posts the square poster with the Release link and then the wide X poster to the team Telegram group after each GitHub Release, from the unnumbered set in `POSTERS_DIR/telegram/` when staged, else the numbered set, logged), `-vercel <sha>` (runner: the Vercel production state of that sha) |
| `systemd/` | `subrosa-release.service` (oneshot, flock, nice, idle IO, MemoryMax, sets `SUBROSA_RELEASE_ARMED=1`) and `.timer` (every minute, installed disabled) |
| `sudoers/subrosa-release` | literal rules for sudo-rs (Ubuntu 26.04); also `subrosa-deploy` and `subrosa-restart <unit>` (app/hosting/sbin), one literal unit name each, checked against the unit files by `app/hosting/test_service_names.py` |
| `sandbox/` | Ubuntu 26.04 + sudo-rs + CI's Bun and Foundry; local bare remotes, fake GitHub/Telegram; `run-sandbox.sh clean|inject` |
| `test_release.py` | unit tests for UTC, arming, local-target guard, dependants, gap, keyed alerts, the site/ gate (fake npm) |

## One pass
apply (cherry-pick -S onto private main) -> gate (typecheck + the touched tests; contracts/out rebuilt when the
contracts tree changes; deps reinstalled when a lock file changes; an update that changes `site/` runs, with `NODE`/`NPM`
from paths.conf, `npm ci --ignore-scripts` when site's lock hash changes, then `npm exec --no -- tsc --noEmit`,
`npm test` and `NEXT_PUBLIC_SITE_URL=$SITE_URL npm run build`) -> push private main (the switch) -> check ->
frontend (updates that change site/: Vercel READY for the landed sha) ->
side channels: sync-public.py into the mirror + push public; GitHub Release `update-NN` with both posters; Telegram;
the enclave batch (below).

- Before the switch: a fetch/push/install failure (and, for a `site/` update, node or npm missing or `SITE_URL` empty)
  stays pending and is retried every pass (alert after 3 tries, keyed);
  a red gate retries 3 passes then holds; a conflict or unsigned queued commit holds at once. Nothing is reverted.
- After the switch: a failed check rolls back with a signed revert and an alert; a rollback that fails writes PAUSE,
  alerts, and leaves the slot `rollback_failed` (fix by hand, `subrosa-release-resolve N released|rolled_back`, then
  `subrosa-release-resume`).
- A held update holds only the updates that need it; status prints `waits on slot N`. `subrosa-release-resume N` puts it back.
- Frontend live (crypto-tech-updates "Before arming"): for an update that changes `site/`, `wait_frontend` asks
  `sudo subrosa-release-vercel <landed sha>` (READY / BUILDING / ERROR / none) every `FRONTEND_POLL_SECONDS` for up to
  `FRONTEND_WAIT_SECONDS` a pass. Still building: retried next pass (only this step, the deploy is not rerun). ERROR, or
  not READY `FRONTEND_DEADLINE_MINUTES` (30) after the first wait: a failed post-release check (signed revert, held);
  the revert's own deployment is never waited for, so there is no rollback loop. No token saved (wrapper exit 3): the
  old site fingerprint check (`SITE_URL`, hashed `/_next/static` assets changed and stable twice) as the fallback,
  which warns and never rolls back. Token: app/hosting/README.md.
- Public CHANGELOG.md: before each public copy the runner adds one entry per released update to
  `STATE_DIR/changelog.json` (keyed by slot, written once, never for a held, failed or rolled-back update);
  sync-public.py (`SYNC_CHANGELOG`) puts `## Update N: <title>` (the GitHub Release title) with the date and the
  public notes into the public CHANGELOG.md, newest first, in the same signed public commit that copies the update.
  Note headings match in any case (`## PUBLIC NOTES` or `## Public notes`).
- Public gate: the mirror is pushed only after the synced tip's own `.github/scripts/ci-local.sh` (the public CI's
  steps) passes in a checkout of that exact tip (`PUBLIC_GATE_DIR`); the gated sha is what is pushed. A failed step
  holds the push and alerts `PUBLIC COPY HELD` naming the failed steps; the tip runs again after
  `PUBLIC_GATE_RETRY_MINUTES`. The runner box needs slither, semgrep and gitleaks on PATH for it.
- Public copy, Release and Telegram failures never block the next update; they retry each pass, alerts keyed by cause, hourly.
- Times are UTC only (`Z`); `subrosa-release-move-launch <ISO Z>` is refused once an update is out.

## Enclave batches (D86)
37 of the 72 updates change code that runs in the Phala CVM. The CVM is upgraded in batches, not per update: at most
once per `ENCLAVE_BATCH_SECONDS` (21600 s = 6 h) window, windows aligned to the launch time (the first batch is due
one period after launch; 12 over the 3 days). Each pass after the side channels, `enclave_tick`:
1. Waits (at most `ENCLAVE_PUBLIC_WAIT_MINUTES`, 60, after the window opens) for the updates due by the window's
   opening to be out and public, then diffs the image inputs of `app/Dockerfile` (`app/package.json`, `app/bun.lock`,
   `app/tsconfig.json`, `app/src/`, `sdk/src/`) between the public sha of the last good batch (first batch:
   `ENCLAVE_BASE_PUBLIC`, else the public copy of the schedule base) and the public mirror's main. Nothing changed:
   the window is skipped (logged, no alert).
2. Dispatches `.github/workflows/enclave-image.yml` on the public repo for that public tip through the root wrapper
   `sudo subrosa-release-enclave` (request JSON on stdin; the runner never sees the token). The run is found by its
   title `enclave-image <sha>` on later passes; the build has `ENCLAVE_BUILD_DEADLINE_MINUTES` (60).
3. Reads the digest from the run's `enclave-image-digest=sha256:...` log line (the wrapper follows GitHub's log
   redirect without the token) and writes `ENCLAVE_DIR/compose.next.yaml`: the public tip's `app/compose.yaml` with
   every enclave image pinned to that digest (mode 0644, the runner's own copy; private main gets no commit).
4. Runs private main's `app/scripts/deploy/phala-deploy.sh --upgrade` (`PHALA_NPX=$NPX`, `PHALA_CURL=$CURL`, record
   `ENCLAVE_DIR/99901.enclave.json`): the linked CVM gets the new compose only (sealed `/data` and the encrypted env
   stay, never a second CVM, never a delete), then `/v1/health` composeHash equals the CVM's compose hash and the
   version equals `app/package.json`, the statements book is unchanged, and the attestation names the hash. Passed:
   `compose.next.yaml` becomes `compose.yaml`; the state (`enclave` in state.json: `builtPublic`, `digest`,
   `composeHash`, `history`) and `STATE_DIR/log/enclave-batch.log` record it, and a short Telegram line goes out.
- Any failure (dispatch, build, digest, upgrade, health, attestation, timeout): no other attempt until the next
  window, alert `ENCLAVE BATCH HELD` with the reason and the next window, the changes roll into the next window's
  batch. Stopped before sending (exit 1): the old CVM is untouched. Sent and a check failed (exit 3): the runner
  sends the previous `compose.yaml` back with the same `--upgrade` (the alert says whether that worked).
- An image with the same digest as the live one is recorded without an upgrade. `ENCLAVE_BATCH=0` turns it off (the
  sandbox does). Exits never touch the enclave, so a held batch delays enclave code only, never a withdrawal.
- Release notes: the GitHub Release body, the CHANGELOG entry and the Telegram text of an update that changes an image
  input get one line, computed from the schedule (the first window opening at or after the slot time): "The enclave
  part of this update goes live in the next enclave batch at HH:MM UTC." The posters are unchanged.
- Token: the public repo's fine-grained token in `/etc/subrosa-release/env` (`GH_TOKEN`, or `GH_ACTIONS_TOKEN` when
  set) needs, on the public repo only, Actions: Read and write (dispatch, runs, job logs) besides Contents: Read and
  write (Releases). Metadata read is implied. No packages scope: the workflow pushes with its own `GITHUB_TOKEN`.
- Launch steps on the box: copy `app/deployments/99901.enclave.json` (written by the launch `--apply`) to
  `ENCLAVE_DIR` (owned by `subrosa-release`, 0755); jq, curl and shasum present; the owner logs the phala CLI in once
  as the runner user (`sudo -u subrosa-release -H /opt/subrosa/bin/npx -y phala@1.2.7 login`, device flow in his own
  terminal; the runner never sees a token value); set `ENCLAVE_IMAGE_REPO` (lower case) in paths.conf.

## Arming
A pass releases only when `/etc/subrosa-release/ALLOW_REAL_RELEASE` (fixed path) exists AND the unit set
`SUBROSA_RELEASE_ARMED=1`. With `SANDBOX=1` every target must be local; the fake clock and `inject.json` work only there.
Disarm: delete the flag. Pause: `subrosa-release-pause <what you ship>` (posts "Short planned pause to ship ..." to the team first, no hourly
reminder); a bare `touch <STATE_DIR>/PAUSE` also stops releases but alerts hourly as an unannounced pause.

## Runner git identity
`sync-public.py` refuses public files that contain any committer name or email of the history. Give the release
user a random git identity (the sandbox uses `rr-<12 hex>@release.invalid`) and never write it in the repo: a fixed
"Release Runner" refused the first public copy because the token-ca script mentions "the release runner".

## Installing on the box (not done)
Root installer (users `subrosa-release`, `subrosa-ops`; `/opt/subrosa-release`, wrappers, sudoers with `visudo -cf`
then `visudo -c` and a root session open, units with the timer disabled); three keys made on the server (private
deploy, public deploy, signing) with ssh aliases; `queue.git` push from the Mac; notes and posters copied to
`NOTES_DIR`/`POSTERS_DIR` (numbered `update-NN(-wide).png` for Releases; the Telegram set, no number, in
`POSTERS_DIR/telegram/` under the same names); `sync.env`, `env` (GH_TOKEN fine-grained: Contents and Actions read/write on the public repo, TG_TOKEN, TG_CHAT) saved by the owner; the enclave batch launch steps above; Bun 1.4.4
and Foundry v1.8.4 in the release user's home; `release.py init`; then crypto-release-hardening steps 3 to 5
(rehearsal, alert test, calibration) and the arming step.

## Team posts (crypto-telegram-ops, crypto-launch-day)
- Every time the team reads is UTC first, then `TEAM_TZ` (default Europe/Moscow) and `OWNER_TZ` (default
  America/New_York), DST from tzdata (`zones()`; both may be set in paths.conf).
- Pause, resume, hold and launch moves post at once in plain words when the armed flag is present; unarmed, they print
  the draft only. A gate retry that may still heal is log only; HELD, ROLLED BACK, ROLLBACK INCOMPLETE and an
  unannounced PAUSE say who acts and whether users are affected.
- `subrosa-release-schedule-post` prints the schedule from this server's queue (saved to `STATE_DIR/schedule-post.txt`,
  chunks under 3,800 characters); `subrosa-release-schedule-post post` sends it (armed only).
- No bot token saved yet (`TG_TOKEN` empty in `/etc/subrosa-release/env`): `-notify` and `-announce` print a dry run
  and exit 0, so nothing piles up to flood the group the day the owner saves the token (set-runner-tokens.sh).
- The team alert glossary (what each alert means, who acts, what to do) is kept with the private launch docs.
