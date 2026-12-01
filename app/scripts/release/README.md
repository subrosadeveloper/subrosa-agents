# Release runner (tech updates, one per hour)

Ported from the Plynth VPS runner (skills repo `examples/crypto-tech-updates/vps-runner-plynth-example`) to Subrosa's
layout. Nothing here is installed or armed; see "Installing on the box" below.

| File | What it is |
|---|---|
| `release.py` | the state machine: `tick` (one pass), `status`, `init`, `set-times`, `hold`, `resume`, `resolve` |
| `paths.conf.example` | `/etc/subrosa-release/paths.conf` (no secrets) |
| `needs.json` | declared dependencies from RELEASE-ORDER-ELYSIUM.md; same-file needs are derived by `init` |
| `sbin/` | root wrappers in `/usr/local/sbin`: `-status`, `-hold`, `-resume`, `-resolve`, `-move-launch` (ops), `-notify`, `-ghrelease`, `-announce` (runner, stdin only, read the root-only tokens; `-announce` posts the square poster with the Release link and then the wide X poster to the team Telegram group after each GitHub Release), `-vercel <sha>` (runner: the Vercel production state of that sha) |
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
side channels: sync-public.py into the mirror + push public; GitHub Release `update-NN` with both posters; Telegram.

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

## Arming
A pass releases only when `/etc/subrosa-release/ALLOW_REAL_RELEASE` (fixed path) exists AND the unit set
`SUBROSA_RELEASE_ARMED=1`. With `SANDBOX=1` every target must be local; the fake clock and `inject.json` work only there.
Disarm: delete the flag. Pause: `touch <STATE_DIR>/PAUSE`.

## Runner git identity
`sync-public.py` refuses public files that contain any committer name or email of the history. Give the release
user a random git identity (the sandbox uses `rr-<12 hex>@release.invalid`) and never write it in the repo: a fixed
"Release Runner" refused the first public copy because the token-ca script mentions "the release runner".

## Installing on the box (not done)
Root installer (users `subrosa-release`, `subrosa-ops`; `/opt/subrosa-release`, wrappers, sudoers with `visudo -cf`
then `visudo -c` and a root session open, units with the timer disabled); three keys made on the server (private
deploy, public deploy, signing) with ssh aliases; `queue.git` push from the Mac; notes and posters copied to
`NOTES_DIR`/`POSTERS_DIR`; `sync.env`, `env` (GH_TOKEN fine-grained, TG_TOKEN, TG_CHAT) saved by the owner; Bun 1.4.4
and Foundry v1.8.4 in the release user's home; `release.py init`; then crypto-release-hardening steps 3 to 5
(rehearsal, alert test, calibration) and the arming step.
