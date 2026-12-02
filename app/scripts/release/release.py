#!/usr/bin/env python3
"""Subrosa tech-update release runner (one pass per systemd timer tick).

Ported from the proven Plynth VPS runner (skills repo examples/crypto-tech-updates/vps-runner-plynth-example,
lib/release.py) to Subrosa's layout: the private dev repo, the signed public copy made by
.github/scripts/sync/sync-public.py, a GitHub Release per update with both posters, and a Telegram post.

One slot per hour from a launch time in UTC. For the due slot, one pass does:
  apply   fetch, reset the release checkout's main to private main, verify the queued commit's signature,
          cherry-pick it signed (a conflict holds the update: the queue needs a rebase)
  gate    targeted tests and type checks of the packages it touches, in a separate gate worktree
  push    push private main (THE SWITCH: before it nothing is visible anywhere, so failures are retried, never reverted)
  check   private main on the remote is the landed sha (plus an optional POST_CHECK command)
          a failed check rolls back: signed revert, push, update held, alert; a rollback that fails PAUSEs + alerts
  then the side channels, each best effort, retried every pass, never blocking the next update:
  public  sync-public.py into the local public mirror, then push the mirror to the public remote
  release GitHub Release update-NN with the notes and both posters (root wrapper, token never seen here)
  notify  Telegram post through the root notify wrapper (outbox, retried)
  enclave D86 enclave batch, at most once per 6 h window from the launch, only when the public tip changed an image
          input: public enclave-image workflow (root wrapper subrosa-release-enclave), digest pinned in the runner's
          own compose copy, phala-deploy.sh --upgrade of the linked CVM, health and attestation; a failure holds the
          batch until the next window (ENCLAVE BATCH HELD) and the running enclave keeps running

Failure classes:
  Transient  infrastructure before the switch (fetch, push, install): stays pending, retried each pass, alert after
             TRANSIENT_ALERT_AFTER attempts, keyed by cause, hourly.
  Fail       the update is wrong (gate red): retried up to GATE_RETRIES passes, then held; alert each time.
  Hold       retrying cannot help (cherry-pick conflict, unsigned queued commit): held at once.
A held update holds only the updates that need it (same files or a declared dependency); the rest keep releasing.

Arming: a pass releases only when /etc/subrosa-release/ALLOW_REAL_RELEASE exists AND the service set
SUBROSA_RELEASE_ARMED=1. With SANDBOX=1 in paths.conf every target (private, public, GitHub API, Telegram API) must be
local, and only then are the fake clock (SUBROSA_NOW) and the failure injections (inject.json) honoured.

Commands:
  release.py tick                       one pass (the service runs this)
  release.py status                     slots with their UTC times and states
  release.py init --order F --notes D --base REF --queue REF --launch-at ISO [--needs F]
  release.py set-times --launch-at ISO  move the launch (refused once anything is out)
  release.py hold SLOT [REASON] | resume [SLOT] | resolve SLOT released|rolled_back
  release.py pause [REASON]             planned pause, announced to the team before it starts (resume to end it)
  release.py schedule-post [post]       the team's schedule (UTC, team zone, owner zone) from this queue; post sends it
"""
import datetime as dt
import fcntl
import hashlib
import json
import os
import re
import shlex
import subprocess
import sys
import time

UTC = dt.timezone.utc
REAL_FLAG = "/etc/subrosa-release/ALLOW_REAL_RELEASE"  # fixed path, never read from paths.conf
ARM_ENV = "SUBROSA_RELEASE_ARMED"
TRANSIENT_EXIT = 75
DEFAULTS = {
    "STATE_DIR": "/var/lib/subrosa-release/state",
    "REPO": "/var/lib/subrosa-release/backend",
    "GATE_DIR": "/var/lib/subrosa-release/gate",
    "QUEUE_URL": "/var/lib/subrosa-release/queue.git",
    "QUEUE_BRANCH": "tu-queue-final",
    "PRIVATE_REMOTE": "git@github-private:<owner>/subrosa-backend.git",
    "PUBLIC_MIRROR": "/var/lib/subrosa-release/public-mirror.git",
    "PUBLIC_REMOTE": "git@github-public:<public-owner>/subrosa.git",
    "SYNC_ENV": "/etc/subrosa-release/sync.env",
    "NOTES_DIR": "/var/lib/subrosa-release/notes",
    "SBIN": "/usr/local/sbin",
    "SUDO": "sudo -n",
    "GH_API": "https://api.github.com",
    "GH_REPO": "<public-owner>/subrosa",
    "TG_API": "https://api.telegram.org",
    "BUN": "/var/lib/subrosa-release/.bun/bin/bun",
    "FORGE": "/var/lib/subrosa-release/.foundry/bin/forge",
    # site/ (the live app, npm + vitest + next build) is gated with Node: npm runs as a node script, so NODE's folder
    # goes first on PATH (the box links both into /opt/subrosa/bin, toolchain.sh)
    "NODE": "/opt/subrosa/bin/node",
    "NPM": "/opt/subrosa/bin/npm",
    "PG_BIN": "/usr/lib/postgresql/18/bin",
    "SLOT_MINUTES": "60",
    "MIN_GAP_MINUTES": "2",
    "GATE_RETRIES": "3",
    "TRANSIENT_ALERT_AFTER": "3",
    "POST_CHECK": "",
    # Frontend live = the Vercel production deployment of the landed sha is READY (root wrapper subrosa-release-vercel).
    # Waited for only when the update changes site/: polled every FRONTEND_POLL_SECONDS for up to FRONTEND_WAIT_SECONDS
    # per pass; still building after that = retried next pass (only this step); not READY FRONTEND_DEADLINE_MINUTES after
    # the first wait, or ERROR, = a failed post-release check (rollback, update held).
    "FRONTEND_WAIT_SECONDS": "300",
    "FRONTEND_POLL_SECONDS": "15",
    "FRONTEND_DEADLINE_MINUTES": "30",
    # fallback only, when no Vercel token is saved: the live site's hashed /_next/static assets must change
    "SITE_URL": "",
    "SANDBOX": "0",
    "SYNC_SCRIPT": ".github/scripts/sync/sync-public.py",  # relative to REPO (private main); the sandbox points it at the worktree
    # The public gate (crypto-public-ci-green#2): before the mirror is pushed, the synced tip's own
    # .github/scripts/ci-local.sh (every step public CI runs) runs in this checkout of that exact tip; any failure holds
    # the push (slots stay pending) and alerts. A failed tip is tried again after PUBLIC_GATE_RETRY_MINUTES (a full run
    # is long and the release line waits for it); a passed tip is never gated twice (a failed push only re-pushes).
    "PUBLIC_GATE_DIR": "/var/lib/subrosa-release/public-gate",
    "PUBLIC_GATE_TIMEOUT": "10800",
    "PUBLIC_GATE_RETRY_MINUTES": "60",
    "PUBLIC_GATE": "",  # sandbox only: a stand-in command for the gate; the box always runs the tree's ci-local.sh
    # D86 enclave batch: at most once per ENCLAVE_BATCH_SECONDS window (windows start at the launch time; the first batch
    # is due one period after launch) and only when the public tip changed an image input since the last good batch:
    # build the public tip's image with the public enclave-image workflow (root wrapper subrosa-release-enclave, the token
    # stays root-only), pin its digest in the runner's own compose copy (ENCLAVE_DIR, never a commit), upgrade the
    # linked CVM (phala-deploy.sh --upgrade: sealed /data kept, never a second CVM), health and attestation. Any failure
    # holds the batch until the next window and alerts ENCLAVE BATCH HELD; the running enclave keeps running.
    "ENCLAVE_BATCH": "1",
    "ENCLAVE_BATCH_SECONDS": "21600",
    "ENCLAVE_DIR": "/var/lib/subrosa-release/enclave",
    "ENCLAVE_IMAGE_REPO": "ghcr.io/<public-owner>/subrosa-enclave",
    "ENCLAVE_BUILD_DEADLINE_MINUTES": "60",
    # a batch waits (at most this long after its window opens) for updates due by then to be out and public
    "ENCLAVE_PUBLIC_WAIT_MINUTES": "60",
    # the public sha the live CVM was built from; empty = the public copy of the schedule base (D82: launch main)
    "ENCLAVE_BASE_PUBLIC": "",
    "PHALA_DEPLOY": "app/scripts/deploy/phala-deploy.sh",  # relative to REPO (private main's copy); sandbox may override
    "NPX": "/opt/subrosa/bin/npx",
    "CURL": "/usr/bin/curl",
    "ENCLAVE_UPGRADE_TIMEOUT": "3600",
}
# app/Dockerfile copies exactly these into the enclave image (a change anywhere else never needs a batch)
IMAGE_INPUTS = ("app/package.json", "app/bun.lock", "app/tsconfig.json", "app/src/", "sdk/src/")
PKGS = ("sdk", "app", "web")
SITE = "site"  # npm, not bun: its own lockfile (package-lock.json), gated by gate_site()
# DR3-5: the gate installs exactly the lockfile and runs no package's install scripts (a dependency's postinstall
# would run as the runner user, before any test has looked at the tree); subrosa-deploy uses the same two flags
INSTALL_ARGS = ("install", "--frozen-lockfile", "--ignore-scripts")


class Transient(Exception):
    pass


class Fail(Exception):
    pass


class Hold(Exception):
    pass


class Refused(Exception):
    pass


# ---------------------------------------------------------------- config, time, io
def load_conf(path=None):
    path = path or os.environ.get("SUBROSA_RELEASE_CONF", "/etc/subrosa-release/paths.conf")
    cfg = dict(DEFAULTS)
    if os.path.exists(path):
        for line in open(path):
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            cfg[k.strip()] = v.strip().strip('"')
    cfg["_conf"] = path
    return cfg


CFG = {}


def sandbox():
    return CFG.get("SANDBOX") == "1"


def now():
    fake = os.environ.get("SUBROSA_NOW")
    if fake and sandbox():
        return parse(fake)
    return dt.datetime.now(UTC)


def parse(s):
    """UTC only: an ISO time must end in Z or +00:00; anything else is refused."""
    if not re.search(r"(Z|\+00:?00)$", s.strip()):
        raise SystemExit(f"refused: {s!r} is not a UTC time (end it with Z)")
    return dt.datetime.fromisoformat(s.strip().replace("Z", "+00:00")).astimezone(UTC)


def iso(t):
    return t.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def path(name):
    return os.path.join(CFG["STATE_DIR"], name)


def load(name, default):
    try:
        with open(path(name)) as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def save(name, obj):
    p = path(name)
    tmp = p + ".tmp"
    with open(tmp, "w") as f:
        json.dump(obj, f, indent=1, sort_keys=True)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, p)


def say(msg):
    line = f"{iso(now())} {msg}"
    print(line, flush=True)
    os.makedirs(path("log"), exist_ok=True)
    with open(path("log/release.log"), "a") as f:
        f.write(line + "\n")


def run(cmd, cwd=None, env=None, inp=None, timeout=1800):
    try:
        p = subprocess.run(cmd, cwd=cwd, env=env, input=inp, capture_output=True, text=True, timeout=timeout)
        return p.returncode, (p.stdout or "") + (p.stderr or "")
    except subprocess.TimeoutExpired:
        return 124, f"timed out after {timeout} s: {' '.join(cmd)[:120]}"
    except FileNotFoundError as e:
        return 127, str(e)


def git(*a, cwd=None, ok=False, timeout=600):
    code, out = run(["git", *a], cwd=cwd or CFG["REPO"], timeout=timeout)
    if code and not ok:
        raise Transient(f"git {' '.join(a)[:80]} failed: {out.strip()[-200:]}")
    return out.strip() if not code else None


def sudo(*cmd):
    return CFG["SUDO"].split() + list(cmd)


# ---------------------------------------------------------------- the arming guard
def is_local(url):
    return bool(url) and (url.startswith("/") or url.startswith("file://")
                          or re.match(r"^https?://(127\.0\.0\.1|localhost)(:\d+)?(/|$)", url) is not None)


def targets():
    t = {"public remote": CFG["PUBLIC_REMOTE"], "GitHub API": CFG["GH_API"], "Telegram API": CFG["TG_API"]}
    if CFG.get("SITE_URL"):
        t["site"] = CFG["SITE_URL"]
    # the URL git really uses (after any insteadOf rewrite), not the configured one
    t["private remote"] = git("ls-remote", "--get-url", "origin", ok=True) or CFG["PRIVATE_REMOTE"]
    return t


def guard():
    """Raise Refused unless this pass may release. Nothing has been touched when it raises."""
    if not os.path.exists(REAL_FLAG) or os.environ.get(ARM_ENV) != "1":
        raise Refused(f"not armed ({REAL_FLAG} and {ARM_ENV}=1 from the service are both required)")
    tg = targets()
    if sandbox():
        bad = {k: v for k, v in tg.items() if not is_local(v)}
        if bad:
            raise Refused(f"SANDBOX=1 but a target is not local: {bad}")
    elif os.environ.get("SUBROSA_NOW") or os.path.exists(path("inject.json")):
        raise Refused("fake clock or failure injection present outside the sandbox")


def inject(kind, slot):
    """Sandbox only: inject.json {"gate": {"5": 2}} fails slot 5's gate twice. Counts go down as they fire."""
    if not sandbox():
        return False
    inj = load("inject.json", {})
    n = inj.get(kind, {}).get(str(slot), 0)
    if n > 0:
        inj[kind][str(slot)] = n - 1
        save("inject.json", inj)
        return True
    return False


# ---------------------------------------------------------------- notifications (never block)
def notify(st, text, key=None, every=3600):
    """Queue a Telegram message. With a key, one message per key per `every` seconds (alerts keyed by cause)."""
    if key:
        last = st.setdefault("alerts", {}).get(key)
        # a stamp in the future (the clock ran ahead, then was fixed) is stale: never let it mute the alert
        if last and 0 <= (now() - parse(last)).total_seconds() < every:
            return
        st["alerts"][key] = iso(now())
    st.setdefault("outbox", []).append({"text": text[:3800], "at": iso(now())})
    say(f"notify queued: {text.splitlines()[0][:140]}")


def flush_outbox(st):
    box = st.get("outbox", [])
    sent = 0
    while box:
        code, out = run(sudo(os.path.join(CFG["SBIN"], "subrosa-release-notify")), inp=box[0]["text"], timeout=60)
        if code:
            st["tgDown"] = st.get("tgDown") or iso(now())
            say(f"telegram send failed (exit {code}), {len(box)} message(s) kept for the next pass: {out.strip()[-160:]}")
            break
        box.pop(0)
        sent += 1
    if sent and st.get("tgDown") and not box:
        say(f"telegram back after an outage since {st.pop('tgDown')}")
    st["outbox"] = box
    return sent


# ---------------------------------------------------------------- team posts: plain words, every time in three zones
# Every time the team reads is UTC first, then the team's zone and the owner's, DST from tzdata (crypto-launch-day#1).
# paths.conf may set TEAM_TZ (default Europe/Moscow) and OWNER_TZ (default America/New_York); read with .get so a
# conf without them keeps the defaults. Owner commands (pause, resume, hold, move) post at once when the armed flag is
# present; otherwise they print the draft only (an unarmed runner posts nothing). Without a bot token the notify wrapper
# prints a dry run instead of sending.
def zones(t):
    """'15:00 UTC Tue Dec 1 (18:00 MSK, 10:00 AM EST Tue Dec 1)' for an ISO UTC time or an aware datetime."""
    from zoneinfo import ZoneInfo
    t = (parse(t) if isinstance(t, str) else t).astimezone(UTC)
    team = t.astimezone(ZoneInfo(CFG.get("TEAM_TZ") or "Europe/Moscow"))
    own = t.astimezone(ZoneInfo(CFG.get("OWNER_TZ") or "America/New_York"))

    def day(x):
        return f"{x:%a %b} {x.day}"
    return (f"{t:%H:%M} UTC {day(t)} ({team:%H:%M} {team.tzname()}, "
            f"{own.hour % 12 or 12}:{own:%M %p} {own.tzname()} {day(own)})")


def next_line(s, st):
    """The next update that is waiting, with its time in three zones (a time already passed goes out next pass)."""
    u = next((x for x in s["slots"] if st.get("slots", {}).get(str(x["slot"]), {}).get("status") == "pending"), None)
    if not u:
        return "no update is waiting"
    if parse(u["at"]) <= now():
        return f"Update {u['slot']} on the next pass (it was due at {zones(u['at'])})"
    return f"Update {u['slot']} at {zones(u['at'])}"


def owner_post(st, text):
    """A post for an owner command: sent now when the runner is armed, else only printed as a draft."""
    print(text)
    if os.path.exists(REAL_FLAG):
        notify(st, text)
        flush_outbox(st)
    else:
        print("(not posted: the runner is not armed; paste it to the team group if they should know)")


def schedule_post(s, st):
    """The team's schedule from the server queue: one line per update still to come, grouped by UTC day, each time in
    UTC, the team's zone and the owner's; chunks under 3,800 characters (Telegram's limit is 4,096)."""
    end = "Each update goes live only after its checks pass; one that fails is held, never released broken."
    days, order = {}, []
    for u in s["slots"]:
        if st.get("slots", {}).get(str(u["slot"]), {}).get("status") not in ("pending", "held", None):
            continue
        t = parse(u["at"])
        d = f"{t:%a %b} {t.day} (UTC day)"
        if d not in days:
            days[d] = []
            order.append(d)
        days[d].append(f"{zones(t)}: Update {u['slot']}, {u.get('title', u['id'])}")
    if not order:
        return [f"No updates left on the schedule.\n{end}"]
    chunks, cur = [], "Update schedule (times in UTC, then the team's zone and US Eastern)"
    for d in order:
        block = "\n\n" + d + "\n" + "\n".join(days[d])
        if len(cur) + len(block) > 3700:
            chunks.append(cur)
            cur = block.strip()
        else:
            cur += block
    chunks.append(cur + "\n\n" + end)
    return chunks


# ---------------------------------------------------------------- schedule
def schedule():
    s = load("schedule.json", None)
    if not s:
        raise SystemExit("no schedule.json: run release.py init first")
    return s


def slot_times(s, launch_at):
    t0 = parse(launch_at)
    step = dt.timedelta(minutes=int(s.get("slotMinutes", CFG["SLOT_MINUTES"])))
    for u in s["slots"]:
        u["at"] = iso(t0 + step * (u["slot"] - 1))
    s["launchAt"] = iso(t0)


def note_name(uid):
    m = re.match(r"^(U|C|R|S)(\d+)$", uid)
    if not m:
        raise SystemExit(f"unknown update id {uid}")
    return f"TU{'' if m.group(1) == 'U' else m.group(1)}{int(m.group(2)):02d}.md"


def read_notes(uid, notes_dir=None):
    p = os.path.join(notes_dir or CFG["NOTES_DIR"], note_name(uid))
    text = open(p).read()
    head = text.splitlines()[0]
    title = re.sub(r"\s*\((XS|S|M|L|XL)\)\s*$", "", re.sub(r"^#\s*TU[A-Z]?\d+\.\s*", "", head)).strip()

    def section(name):
        # headings match in any case: most queue notes say "## PUBLIC NOTES"
        m = re.search(r"^## " + re.escape(name) + r"[ \t]*\n(.*?)(?=^## |\Z)", text, re.S | re.M | re.I)
        return m.group(1).strip() if m else ""

    q = re.search(r"Queue: slot (\d+), commit ([0-9a-f]{7,40})", text)
    return {"title": title, "public": section("Public notes"), "telegram": section("Telegram"),
            "slot": int(q.group(1)) if q else None, "commit": q.group(2) if q else None, "file": p}


def cmd_init(a):
    order = open(a["--order"]).read()
    rows = [(int(m.group(1)), m.group(2)) for m in re.finditer(r"^\|\s*(\d+)\s*\|\s*\d+\s*\|\s*([A-Z]\d+)\s*\|", order, re.M)]
    commits = git("rev-list", "--reverse", "--first-parent", f"{a['--base']}..{a['--queue']}").split()
    if len(rows) != len(commits) or [r[0] for r in rows] != list(range(1, len(rows) + 1)):
        raise SystemExit(f"refused: order has {len(rows)} slots, queue has {len(commits)} commits")
    explicit = json.load(open(a["--needs"])) if a.get("--needs") else {}
    slots, last_touch, by_id = [], {}, {}
    for (slot, uid), sha in zip(rows, commits):
        n = read_notes(uid, a["--notes"])
        if n["slot"] != slot or not sha.startswith(n["commit"] or "-"):
            raise SystemExit(f"refused: {note_name(uid)} says slot {n['slot']} commit {n['commit']}, queue has slot {slot} = {sha[:10]}")
        files = git("diff-tree", "--no-commit-id", "--name-only", "-r", sha).split()
        needs = sorted({last_touch[f] for f in files if f in last_touch} | {by_id[d] for d in explicit.get(uid, []) if d in by_id})
        for f in files:
            last_touch[f] = slot
        by_id[uid] = slot
        slots.append({"slot": slot, "id": uid, "sha": sha, "title": n["title"], "notes": os.path.basename(n["file"]),
                      "files": files, "needs": needs})
    s = {"base": git("rev-parse", a["--base"]), "queueTip": commits[-1], "slotMinutes": int(CFG["SLOT_MINUTES"]), "slots": slots}
    slot_times(s, a["--launch-at"])
    save("schedule.json", s)
    st = load("state.json", {})
    st.setdefault("slots", {})
    for u in slots:
        st["slots"].setdefault(str(u["slot"]), {"status": "pending", "attempts": 0, "done": []})
    save("state.json", st)
    print(f"schedule: {len(slots)} slots, first {slots[0]['at']}, last {slots[-1]['at']}, base {s['base'][:10]}, tip {s['queueTip'][:10]}")


def cmd_set_times(a):
    with locked():
        s, st = schedule(), load("state.json", {})
        out = [k for k, t in st.get("slots", {}).items() if t["status"] not in ("pending", "held")]
        if out:
            raise SystemExit(f"refused: the launch has started (slots {', '.join(sorted(out, key=int)[:5])} are out); use hold/resume")
        slot_times(s, a["--launch-at"])
        save("schedule.json", s)
        say(f"launch moved to {s['launchAt']}; slot 1 {s['slots'][0]['at']}, slot {len(s['slots'])} {s['slots'][-1]['at']}")
        owner_post(st, f"Launch moved to {zones(s['launchAt'])}. Every update moves with it: Update 1 at "
                       f"{zones(s['slots'][0]['at'])}, the last (Update {len(s['slots'])}) at {zones(s['slots'][-1]['at'])}.")
        save("state.json", st)


# ---------------------------------------------------------------- picking the next update
def blockers(st, s, u, seen=None):
    """Slots that must be released before u: its needs that are not released (recursively named roots)."""
    seen = seen if seen is not None else set()
    out = []
    for n in u["needs"]:
        if n in seen:
            continue
        seen.add(n)
        if st["slots"][str(n)]["status"] != "released":
            out.append(n)
    return out


def next_due(st, s):
    if st.get("lastReleaseAt"):
        gap = (now() - parse(st["lastReleaseAt"])).total_seconds() / 60
        if gap < float(CFG["MIN_GAP_MINUTES"]):
            return None, f"catch-up gap: {gap:.1f} of {CFG['MIN_GAP_MINUTES']} min since the last release"
    waiting = []
    for u in s["slots"]:
        t = st["slots"][str(u["slot"])]
        if t["status"] not in ("pending", "in_progress") or parse(u["at"]) > now():
            continue
        b = blockers(st, s, u)
        if b:
            waiting.append(f"slot {u['slot']} waits on {', '.join('slot %d (%s)' % (x, st['slots'][str(x)]['status']) for x in b)}")
            t["waitingOn"] = b
            continue
        t.pop("waitingOn", None)
        return u, "; ".join(waiting)
    return None, "; ".join(waiting) or "nothing due"


# ---------------------------------------------------------------- steps
def fetch():
    git("fetch", "-q", "origin", timeout=300)
    git("fetch", "-q", "-f", CFG["QUEUE_URL"], f"+refs/heads/{CFG['QUEUE_BRANCH']}:refs/remotes/queue/{CFG['QUEUE_BRANCH']}", timeout=300)


def remote_main():
    out = git("ls-remote", "origin", "refs/heads/main", timeout=120)
    return out.split()[0] if out else ""


def apply_commit(u, t):
    fetch()
    git("cherry-pick", "--abort", ok=True)
    git("checkout", "-q", "-f", "-B", "main", "origin/main")
    git("clean", "-fdq")
    t["prevMain"] = git("rev-parse", "main")
    if git("merge-base", "--is-ancestor", u["sha"], f"refs/remotes/queue/{CFG['QUEUE_BRANCH']}", ok=True) is None:
        raise Hold(f"queued commit {u['sha'][:10]} is not on the server queue (queue rewritten? run the rebase path)")
    if git("verify-commit", u["sha"], ok=True) is None:
        raise Hold(f"queued commit {u['sha'][:10]} is not signed by an allowed signer")
    code, out = run(["git", "cherry-pick", "-S", u["sha"]], cwd=CFG["REPO"])
    if code:
        git("cherry-pick", "--abort", ok=True)
        git("checkout", "-q", "-f", "-B", "main", "origin/main")
        raise Hold(f"cherry-pick of {u['sha'][:10]} onto main conflicts (the queue needs a rebase): {out.strip()[-160:]}")
    t["landedSha"] = git("rev-parse", "main")


def lock_hash(g, p):
    h = hashlib.sha256()
    for f in ("package.json", "bun.lock", "package-lock.json"):
        fp = os.path.join(g, p, f)
        if os.path.exists(fp):
            h.update(open(fp, "rb").read())
    return h.hexdigest()


def gate(u, t):
    g, sha = CFG["GATE_DIR"], t["landedSha"]
    if not os.path.isdir(os.path.join(g, ".git")) and not os.path.isfile(os.path.join(g, ".git")):
        git("worktree", "prune")
        git("worktree", "add", "-f", "--detach", g, sha, timeout=900)
    git("checkout", "-q", "-f", "--detach", sha, cwd=g)
    git("clean", "-fdq", cwd=g)
    if inject("gate", u["slot"]):
        raise Fail("gate: injected test failure (sandbox)")
    files = [f for f in git("diff", "--name-only", f"{sha}^", sha).split() if f]
    env = dict(os.environ, PATH=os.path.dirname(CFG["BUN"]) + ":" + os.path.dirname(CFG["FORGE"]) + ":"
               + CFG["PG_BIN"] + ":" + os.environ.get("PATH", "/usr/bin:/bin"), CI="1")
    bun = CFG["BUN"]
    if not os.access(bun, os.X_OK):
        raise Transient(f"bun is not installed at {bun} (install it; tests are never skipped)")
    installs = load("installs.json", {})
    for p in PKGS:  # a lock file change means a fresh install before the gate (Overdrive 2026-11-20)
        if not os.path.exists(os.path.join(g, p, "package.json")):
            continue
        h = lock_hash(g, p)
        if installs.get(p) != h or not os.path.isdir(os.path.join(g, p, "node_modules")):
            code, out = run([bun, *INSTALL_ARGS], cwd=os.path.join(g, p), env=env, timeout=1200)
            if code:
                raise Transient(f"bun install in {p} failed (exit {code}): {out.strip()[-200:]}")
            installs[p] = h
            save("installs.json", installs)
    ran = []
    tree = git("rev-parse", f"{sha}:contracts", ok=True)
    if tree and (installs.get("contracts") != tree or not os.path.isdir(os.path.join(g, "contracts", "out"))):
        # the app tests start anvil and deploy from contracts/out: build it whenever the contracts tree changes
        if not os.access(CFG["FORGE"], os.X_OK):
            raise Transient(f"forge is not installed at {CFG['FORGE']} (install it; tests are never skipped)")
        code, out = run([CFG["FORGE"], "build"], cwd=os.path.join(g, "contracts"), env=env, timeout=3600)
        if code:
            raise Fail(f"gate: forge build failed: {out.strip()[-200:]}")
        installs["contracts"] = tree
        save("installs.json", installs)
    for p in PKGS:
        mine = [f[len(p) + 1:] for f in files if f.startswith(p + "/")]
        if not mine:
            continue
        cmds = [([bun, "x", "tsc", "--noEmit", "-p", "."], "typecheck")]
        # owner scripts (<pkg>/scripts/<tool>/): their own shell and Python tests, changed ones or the tool's test folder
        scripts = [f for f in mine if f.startswith("scripts/")]
        stests = {f for f in scripts if re.search(r"/test/test_[^/]+\.(sh|py)$", f)}
        for tool in {"/".join(f.split("/")[:2]) for f in scripts} - {"/".join(f.split("/")[:2]) for f in stests}:
            td = os.path.join(g, p, tool, "test")
            if os.path.isdir(td):
                stests |= {f"{tool}/test/{x}" for x in os.listdir(td) if re.fullmatch(r"test_[^/]+\.(sh|py)", x)}
        for f in sorted(x for x in stests if os.path.exists(os.path.join(g, p, x))):
            cmds.append(((["bash"] if f.endswith(".sh") else [sys.executable]) + [f], f))
        code_files = [f for f in mine if not f.startswith("scripts/")]
        tests = [f for f in code_files if re.search(r"\.test\.tsx?$", f) and not f.startswith("e2e/") and os.path.exists(os.path.join(g, p, f))]
        if not tests and code_files:  # no test changed: the tests of the source folders it changed, else the package suite
            dirs = {os.path.dirname(f).replace("src/", "test/", 1) for f in code_files if f.startswith("src/")}
            tests = sorted(d for d in dirs if os.path.isdir(os.path.join(g, p, d)))
        args = ["./" + x for x in tests]
        if code_files:
            if p == "web":  # as CI: the dist tests read the build, so build first
                cmds += [([bun, "run", "build"], "build"), ([bun, "x", "vitest", "run", *args], "vitest")]
            else:
                cmds.append(([bun, "test", *args], "bun test"))
        for cmd, label in cmds:
            code, out = run(cmd, cwd=os.path.join(g, p), env=env, timeout=1800)
            with open(path(f"log/gate-{u['slot']:02d}.log"), "a") as f:
                f.write(f"$ (cd {p}; {' '.join(cmd)})\n{out}\nexit {code}\n")
            if code:
                raise Fail(f"gate: {p} {label} failed (exit {code}): {out.strip().splitlines()[-1][:200] if out.strip() else ''}")
            ran.append(f"{p}:{label}:{len(tests) or 'all'}")
    if any(f.startswith("contracts/") for f in files):
        if not os.access(CFG["FORGE"], os.X_OK):
            raise Transient(f"forge is not installed at {CFG['FORGE']} (install it; tests are never skipped)")
        code, out = run([CFG["FORGE"], "test"], cwd=os.path.join(g, "contracts"), timeout=3600)
        if code:
            raise Fail(f"gate: forge test failed: {out.strip()[-200:]}")
        ran.append("contracts:forge test")
    if any(f.startswith(SITE + "/") for f in files) and os.path.exists(os.path.join(g, SITE, "package.json")):
        ran += gate_site(u, g, env, installs)
    return ran or ["no package touched (docs only)"]


def gate_site(u, g, env, installs):
    """A slot that changes site/ (the live app) is built and tested as CI would before it ships ("No skipped tests"):
    npm ci --ignore-scripts when its lock hash changes (or node_modules is gone), then tsc, npm test and a production
    next build against the real origin. Node or npm missing, a failed install or no SITE_URL: Transient (retried, alert
    after the cap). A red typecheck, test or build: Fail."""
    node, npm = CFG["NODE"], CFG["NPM"]
    for name, exe in (("node", node), ("npm", npm)):
        if not os.access(exe, os.X_OK):
            raise Transient(f"{name} is not installed at {exe} (install it; tests are never skipped)")
    site_url = CFG.get("SITE_URL", "").strip().rstrip("/")
    if not site_url:
        raise Transient("SITE_URL is not set in paths.conf: the site/ production build needs NEXT_PUBLIC_SITE_URL")
    env = dict(env, PATH=os.path.dirname(node) + ":" + os.path.dirname(npm) + ":" + env.get("PATH", ""),
               NEXT_TELEMETRY_DISABLED="1")
    d = os.path.join(g, SITE)
    h = lock_hash(g, SITE)
    if installs.get(SITE) != h or not os.path.isdir(os.path.join(d, "node_modules")):
        code, out = run([npm, "ci", "--ignore-scripts"], cwd=d, env=env, timeout=1200)
        if code:
            raise Transient(f"npm ci in {SITE} failed (exit {code}): {out.strip()[-200:]}")
        installs[SITE] = h
        save("installs.json", installs)
    ran = []
    # `npm exec --no` is npx that never downloads: tsc must come from the lockfile's node_modules
    for cmd, label, extra in (([npm, "exec", "--no", "--", "tsc", "--noEmit"], "typecheck", {}),
                              ([npm, "test"], "npm test", {}),
                              ([npm, "run", "build"], "build", {"NEXT_PUBLIC_SITE_URL": site_url})):
        code, out = run(cmd, cwd=d, env=dict(env, **extra), timeout=1800)
        with open(path(f"log/gate-{u['slot']:02d}.log"), "a") as f:
            f.write(f"$ (cd {SITE}; {' '.join(cmd)})\n{out}\nexit {code}\n")
        if code:
            raise Fail(f"gate: {SITE} {label} failed (exit {code}): {out.strip().splitlines()[-1][:200] if out.strip() else ''}")
        ran.append(f"{SITE}:{label}")
    return ran


def push_private(u, t):
    rm = remote_main()
    if rm == t["landedSha"]:
        return "adopted (already on private main)"
    if rm != t["prevMain"]:
        raise Transient(f"private main moved under the runner ({rm[:10]} != {t['prevMain'][:10]}); refetch next pass")
    if inject("push_private", u["slot"]):
        raise Transient("push of private main failed: injected (sandbox)")
    code, out = run(["git", "push", "-q", "origin", "main"], cwd=CFG["REPO"], timeout=300)
    if code and remote_main() != t["landedSha"]:
        raise Transient(f"push of private main failed (nothing switched): {out.strip()[-200:]}")
    return "pushed"


def post_check(u, t):
    if remote_main() != t["landedSha"]:
        raise Fail("post-release check: private main on the remote is not the landed sha")
    if inject("postcheck", u["slot"]):
        raise Fail("post-release check failed: injected (sandbox)")
    if CFG["POST_CHECK"]:
        code, out = run(["/bin/sh", "-c", CFG["POST_CHECK"]], cwd=CFG["REPO"], timeout=600,
                        env=dict(os.environ, LANDED=t["landedSha"], SLOT=str(u["slot"])))
        if code == TRANSIENT_EXIT:  # busy (subrosa-deploy: another deploy holds the lock): retry later, never roll back
            raise Transient(f"post-release step busy (exit {TRANSIENT_EXIT}), retried next pass: {out.strip()[-200:]}")
        if code:
            raise Fail(f"post-release check failed (exit {code}): {out.strip()[-200:]}")


def site_changed(sha):
    """The update changes the site (the Vercel project subrosa-site builds site/)."""
    out = git("diff", "--name-only", f"{sha}^", sha, "--", "site/", ok=True)
    return bool(out and out.strip())


def vercel_state(sha):
    """READY | BUILDING | ERROR | none from the root wrapper; NOTOKEN when no token is saved; else UNKNOWN (polled again)."""
    code, out = run(sudo(os.path.join(CFG["SBIN"], "subrosa-release-vercel"), sha), timeout=90)
    word = (out.strip().splitlines() or [""])[-1].strip()
    if code == 0 and word in ("READY", "BUILDING", "ERROR", "none"):
        return word, ""
    if code == 3:
        return "NOTOKEN", ""
    return "UNKNOWN", f"exit {code}: {out.strip()[-160:]}"


def site_fingerprint():
    """Fallback only: sha256 of the sorted hashed /_next/static asset paths on the live home page, or None."""
    import urllib.request
    try:
        with urllib.request.urlopen(urllib.request.Request(CFG["SITE_URL"], headers={"Cache-Control": "no-cache"}), timeout=30) as r:
            html = r.read(4 * 1024 * 1024).decode("utf-8", "replace")
    except Exception:
        return None
    assets = sorted(set(re.findall(r"/_next/static/[A-Za-z0-9._~/-]+", html)))
    return hashlib.sha256("\n".join(assets).encode()).hexdigest() if assets else None


def wait_frontend(u, t):
    """Frontend live = the Vercel production deployment of this exact sha is READY. Only for updates that change
    site/. ERROR (or not READY by the deadline) raises Fail: rolled back like any failed post-release check, and the
    revert is never waited for (no rollback loop). Still building at the end of this pass's wait raises Transient: the
    next pass runs only this step again. No token saved: the old site fingerprint check (warn, never roll back)."""
    sha = t["landedSha"]
    if not site_changed(sha):
        return "no site change"
    since = t.setdefault("frontendSince", iso(now()))
    deadline = parse(since) + dt.timedelta(minutes=int(CFG["FRONTEND_DEADLINE_MINUTES"]))
    stop = time.time() + float(CFG["FRONTEND_WAIT_SECONDS"])
    state, why = "none", ""
    while True:
        state, why = vercel_state(sha)
        if state == "NOTOKEN":
            return fingerprint_fallback(u, t, deadline, stop)
        if state == "READY":
            return f"Vercel READY {sha[:10]}"
        if state == "ERROR":
            raise Fail(f"post-release check: the Vercel production deployment of {sha[:10]} is ERROR")
        if now() >= deadline:
            raise Fail(f"post-release check: the Vercel production deployment of {sha[:10]} is not READY "
                       f"{CFG['FRONTEND_DEADLINE_MINUTES']} min after the push (last: {state}{' ' + why if why else ''})")
        if time.time() >= stop:
            raise Transient(f"Vercel production deployment of {sha[:10]} not READY yet ({state}{' ' + why if why else ''}), checked again next pass")
        time.sleep(float(CFG["FRONTEND_POLL_SECONDS"]))


def fingerprint_fallback(u, t, deadline, stop):
    pre = t.get("sitePre")
    if not CFG.get("SITE_URL") or not pre:
        return "unchecked: no Vercel token saved and no SITE_URL fingerprint"
    last = None
    while True:
        fp = site_fingerprint()
        if fp and fp != pre:
            if fp == last:  # changed and the same on two polls in a row
                return f"site fingerprint changed ({fp[:12]}; no Vercel token, fallback)"
            last = fp
        elif now() >= deadline:
            # a site/ change need not change a hashed asset (tests, docs): warn, never roll back on the fallback
            return f"site fingerprint unchanged after {CFG['FRONTEND_DEADLINE_MINUTES']} min (no Vercel token, fallback)"
        if time.time() >= stop:
            raise Transient(f"site not changed yet (no Vercel token, fingerprint fallback), checked again next pass")
        time.sleep(float(CFG["FRONTEND_POLL_SECONDS"]))


def rollback(st, u, t, reason):
    """The update is on private main and is not right: signed revert, push, hold it. Never silent; a rollback that
    fails PAUSEs the runner (no loop) and leaves the update in rollback_failed, never in_progress."""
    problems = []
    say(f"slot {u['slot']} {u['id']}: rolling back ({reason})")
    try:
        if not t.get("revertSha"):
            git("checkout", "-q", "-f", "main")
            git("revert", "--no-edit", "--no-commit", t["landedSha"])
            msg = f"Revert \"{git('log', '-1', '--format=%s', t['landedSha'])}\"\n\nThis reverts commit {t['landedSha']}.\nThe release runner held this update: {reason[:300]}\n"
            code, out = run(["git", "commit", "-q", "-S", "-F", "-"], cwd=CFG["REPO"], inp=msg)
            if code:
                raise Transient(f"revert commit failed: {out.strip()[-160:]}")
            t["revertSha"] = git("rev-parse", "main")
        if inject("rollback_push", u["slot"]):
            raise Transient("push of the revert failed: injected (sandbox)")
        code, out = run(["git", "push", "-q", "origin", "main"], cwd=CFG["REPO"], timeout=300)
        if code:
            raise Transient(f"push of the revert failed: {out.strip()[-160:]}")
    except Transient as e:
        problems.append(str(e))
        git("revert", "--abort", ok=True)
    t.pop("step", None)
    if problems:
        t["status"], t["reason"] = "rollback_failed", f"{reason}; rollback incomplete: {'; '.join(problems)}"
        with open(path("PAUSE"), "w") as f:
            f.write(f"{iso(now())} paused by the runner: rollback of slot {u['slot']} {u['id']} incomplete: {'; '.join(problems)}\n")
        notify(st, f"ROLLBACK INCOMPLETE, releases PAUSED: update {u['slot']} ({u['id']}) {u['title']}\n{reason}\n{'; '.join(problems)}\n"
               f"In plain words: a check failed after update {u['slot']} went out and undoing it did not finish, so the "
               "update may still be live. Users: possibly affected. Nothing else goes out until someone acts. Who acts: "
               f"the owner, now. Fix by hand, then: subrosa-release-resolve {u['slot']} released|rolled_back and subrosa-release-resume")
    else:
        t["status"], t["reason"] = "rolled_back", reason
        notify(st, f"ROLLED BACK update {u['slot']} ({u['id']}) {u['title']}: {reason}. Reverted on private main "
                   f"({t['revertSha'][:10]}), update held; updates that need it wait.\n"
                   f"In plain words: Update {u['slot']} was rolled back because a check after it went out failed. Users: "
                   "possibly for a few minutes; the previous version is back on main. Next: it stays held, the other "
                   "updates keep their times. Who acts: the owner reads the log (a failure in the check alone is a check "
                   f"bug until proven); retry with subrosa-release-resume {u['slot']}.")


def release_one(st, s, u):
    t = st["slots"][str(u["slot"])]
    if t["status"] == "in_progress" and "push" not in t["done"]:
        # crashed before or during the switch: adopt the push if it landed, else start the update again
        if t.get("landedSha") and remote_main() == t["landedSha"]:
            say(f"slot {u['slot']}: adopting a push that landed before the crash ({t['landedSha'][:10]})")
            t["done"] = ["apply", "gate", "push"]
        else:
            t["done"] = []
    t["status"] = "in_progress"
    t["attempts"] = t.get("attempts", 0) + (0 if t["done"] else 1)
    save("state.json", st)
    say(f"slot {u['slot']} {u['id']} attempt {t['attempts']}: {u['title']}")
    try:
        if "apply" not in t["done"]:
            apply_commit(u, t)
            t["done"].append("apply")
            save("state.json", st)
        if "gate" not in t["done"]:
            t["gate"] = gate(u, t)
            t["done"].append("gate")
            save("state.json", st)
        if "push" not in t["done"]:
            t["step"] = "push"
            if CFG.get("SITE_URL") and "sitePre" not in t and site_changed(t["landedSha"]):
                t["sitePre"] = site_fingerprint()  # only used when no Vercel token is saved
            save("state.json", st)
            t["push"] = push_private(u, t)
            if inject("crash_after_push", u["slot"]):
                say(f"slot {u['slot']}: injected crash between the push and the state write (sandbox)")
                os._exit(9)
            t["done"].append("push")
            save("state.json", st)
    except (Transient, Fail, Hold) as e:
        return before_switch_failed(st, u, t, e)
    try:
        if "check" not in t["done"]:
            post_check(u, t)
            t["done"].append("check")
            save("state.json", st)
        t["frontend"] = wait_frontend(u, t)
    except Transient as e:
        # pushed, not yet checked: stays in_progress with the push done, so the next pass runs only the check again
        t["transient"] = t.get("transient", 0) + 1
        t["lastError"] = str(e)[:400]
        say(f"slot {u['slot']}: {e} (try {t['transient']})")
        if t["transient"] >= int(CFG["TRANSIENT_ALERT_AFTER"]):
            notify(st, f"Update {u['slot']} ({u['id']}) post-release step still busy after {t['transient']} tries, still retrying: {e}",
                   key=f"transient:{str(e)[:40]}")
        save("state.json", st)
        return False
    except Fail as e:
        rollback(st, u, t, str(e))
        save("state.json", st)
        return False
    t.update(status="released", releasedAt=iso(now()), public="pending", release="pending")
    for k in ("step", "reason", "transient", "frontendSince"):
        t.pop(k, None)
    st["lastReleaseAt"] = t["releasedAt"]
    n = read_notes(u["id"])
    url = f"https://github.com/{CFG['GH_REPO']}/releases/tag/{tag(u)}"
    notify(st, f"Update {u['slot']} of {len(s['slots'])}: {u['title']}\n\n{with_enclave_line(s, u, n['telegram'] or n['public'])}\n\n{url}")
    save("state.json", st)
    say(f"slot {u['slot']} {u['id']}: RELEASED on private main {t['landedSha'][:10]} (gate: {', '.join(t['gate'])}; frontend: {t.get('frontend', '-')})")
    return True


def before_switch_failed(st, u, t, e):
    """Nothing is visible yet: reset, never revert. Transient retries forever with an alert after the cap; a red gate
    retries GATE_RETRIES passes then holds; a Hold holds at once. Dependants wait; others keep going."""
    git("cherry-pick", "--abort", ok=True)
    git("checkout", "-q", "-f", "-B", "main", "origin/main", ok=True)
    t["done"], t["lastError"] = [], str(e)[:400]
    t.pop("step", None)
    if isinstance(e, Transient):
        t["transient"] = t.get("transient", 0) + 1
        t["attempts"] -= 1
        t["status"] = "pending"
        say(f"slot {u['slot']}: transient before the switch (try {t['transient']}), retried next pass: {e}")
        if t["transient"] >= int(CFG["TRANSIENT_ALERT_AFTER"]):
            notify(st, f"Update {u['slot']} ({u['id']}) keeps failing before the switch ({t['transient']} tries), still retrying: {e}",
                   key=f"transient:{str(e)[:40]}")
    elif isinstance(e, Fail) and t["attempts"] < int(CFG["GATE_RETRIES"]):
        t["status"] = "pending"
        # log only: nothing went out and nobody must act yet; the last failed try is the HELD alert below
        say(f"slot {u['slot']}: {e}; retry {t['attempts']}/{CFG['GATE_RETRIES']} next pass")
    else:
        t["status"], t["reason"], t["heldAt"] = "held", str(e)[:400], iso(now())
        deps = [x["slot"] for x in schedule()["slots"] if u["slot"] in x["needs"]]
        notify(st, f"HELD update {u['slot']} ({u['id']}) {u['title']}: {e}\nUpdates that need it wait: "
                   f"{', '.join(map(str, deps)) or 'none'}. Others keep releasing. Retry: subrosa-release-resume {u['slot']}\n"
                   "In plain words: this update failed its tests before going out, so it was not released. Users: not "
                   "affected, nothing changed. Who acts: the owner reads the log.")
        say(f"slot {u['slot']}: HELD: {e}")
    save("state.json", st)
    return False


# ---------------------------------------------------------------- side channels
def tag(u):
    return f"update-{u['slot']:02d}"


def sync_env():
    env = dict(os.environ)
    if os.path.exists(CFG["SYNC_ENV"]):
        for line in open(CFG["SYNC_ENV"]):
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.replace("export ", "", 1).split("=", 1)
                env[k.strip()] = os.path.expanduser(v.strip().strip('"'))
    env["SYNC_MIRROR"] = CFG["PUBLIC_MIRROR"]
    env["SYNC_BRANCH"] = "main"
    return env


def changelog_add(u, t, s=None):
    """One public CHANGELOG.md entry per released update, keyed by slot: written once, never again on a retry, and only
    for an update that is out (status released with a landed sha). sync-public.py puts it in the public commit that
    copies the landed sha, heading "## Update N: <title>", the GitHub Release title."""
    if t.get("status") != "released" or not t.get("landedSha"):
        return False
    log = load("changelog.json", [])
    if any(int(e["slot"]) == int(u["slot"]) for e in log):
        return False
    n = read_notes(u["id"])
    log.append({"slot": u["slot"], "id": u["id"], "title": u["title"], "private": t["landedSha"],
                "date": (t.get("releasedAt") or iso(now()))[:10], "notes": with_enclave_line(s, u, n["public"])})
    save("changelog.json", log)
    return True


def public_gate(st, pend, tip):
    """Run the public CI's steps on the exact public tip before it is pushed. True only when they all passed."""
    pg = st.get("publicGate") or {}
    if pg.get("sha") == tip and pg.get("ok"):
        return True
    slots = ", ".join(str(u["slot"]) for u in pend)
    if pg.get("sha") == tip and pg.get("at") and 0 <= (now() - parse(pg["at"])).total_seconds() < 60 * int(CFG["PUBLIC_GATE_RETRY_MINUTES"]):
        say(f"public copy held: {tip[:12]} failed the public gate at {pg['at']}, tried again after {CFG['PUBLIC_GATE_RETRY_MINUTES']} min")
        return False
    g, mirror = CFG["PUBLIC_GATE_DIR"], CFG["PUBLIC_MIRROR"]
    if not os.path.exists(os.path.join(g, ".git")):
        git("worktree", "prune", cwd=mirror)
        git("worktree", "add", "-f", "--detach", g, tip, cwd=mirror, timeout=900)
    git("checkout", "-q", "-f", "--detach", tip, cwd=g)
    # every untracked and ignored file goes (build output, old logs), except the package installs ci-local refreshes
    git("clean", "-ffdxq", "-e", "node_modules", cwd=g)
    if git("rev-parse", "HEAD", cwd=g) != tip or git("status", "--porcelain", cwd=g) != "":
        raise Transient(f"the public gate checkout {g} is not exactly {tip[:12]}")
    env = dict(os.environ, CI="1", PATH=":".join([os.path.dirname(CFG["BUN"]), os.path.dirname(CFG["FORGE"]),
                                                  os.path.dirname(CFG["NODE"]), CFG["PG_BIN"], os.environ.get("PATH", "/usr/bin:/bin")]))
    env.pop("CI_LOCAL_SKIP", None)  # never skip a step
    script = os.path.join(g, ".github", "scripts", "ci-local.sh")
    if sandbox() and CFG.get("PUBLIC_GATE"):
        cmd = shlex.split(CFG["PUBLIC_GATE"])
    elif not os.path.isfile(script):
        cmd = None
    else:
        cmd = ["/bin/bash", script]
    if cmd is None:
        code, out = 1, "failed: ci-local.sh is missing from the public tree"
    else:
        code, out = run(cmd, cwd=g, env=env, timeout=int(CFG["PUBLIC_GATE_TIMEOUT"]))
    if code == 0 and inject("public_gate", pend[0]["slot"]):
        code, out = 1, "failed: injected (sandbox)"
    with open(path("log/public-gate.log"), "a") as f:
        f.write(f"--- {iso(now())} {tip}\n{out}\nexit {code}\n")
    lines = out.strip().splitlines()
    ok = code == 0 and "ci-local: all steps passed" in lines[-3:]
    st["publicGate"] = {"sha": tip, "ok": ok, "at": iso(now())}
    if ok:
        say(f"public gate passed on {tip[:12]}")
        return True
    failed = next((l for l in reversed(lines) if l.startswith("failed:")), f"exit {code}: " + (lines[-1][:200] if lines else ""))
    say(f"public copy HELD: the public gate failed on {tip[:12]} ({failed}), nothing pushed")
    notify(st, f"PUBLIC COPY HELD: ci-local {failed} on public tip {tip[:12]}. Nothing was pushed; updates {slots} stay "
               f"private and the gate runs again in {CFG['PUBLIC_GATE_RETRY_MINUTES']} min or on a new tip. "
               f"Log: {path('log/public-gate.log')}", key="public-gate")
    return False


def public_tick(st, s):
    pend = [u for u in s["slots"] if st["slots"][str(u["slot"])].get("public") == "pending"]
    if not pend:
        return
    for u in pend:
        changelog_add(u, st["slots"][str(u["slot"])], s)
    git("checkout", "-q", "-f", "-B", "main", "origin/main")
    env = sync_env()
    env["SYNC_CHANGELOG"] = path("changelog.json")
    script = CFG["SYNC_SCRIPT"] if sandbox() else DEFAULTS["SYNC_SCRIPT"]  # the box always runs private main's copy
    code, out = run([sys.executable, script], cwd=CFG["REPO"], env=env, timeout=1800)
    with open(path("log/sync.log"), "a") as f:
        f.write(f"--- {iso(now())}\n{out}\nexit {code}\n")
    if code:
        out = f"sync-public.py failed: {out.strip()[-300:]}"
    else:
        tip = git("rev-parse", "--verify", "main^{commit}", cwd=CFG["PUBLIC_MIRROR"])
        if not public_gate(st, pend, tip):
            st["publicDown"] = st.get("publicDown") or iso(now())
            return
        if inject("public_push", pend[0]["slot"]):
            code, out = 1, "injected public push failure (sandbox)"
        else:  # push exactly the gated commit, never whatever main points at now
            code, out = run(["git", "-C", CFG["PUBLIC_MIRROR"], "push", "-q", CFG["PUBLIC_REMOTE"], f"{tip}:refs/heads/main"], timeout=300)
    if code:
        say(f"public copy failed (exit {code}) for slots {[u['slot'] for u in pend]}, retried next pass: {out.strip()[-200:]}")
        notify(st, f"PUBLIC COPY FAILED (updates {', '.join(str(u['slot']) for u in pend)} stay private for now, retried every pass): "
                   f"{out.strip()[-300:]}", key="public-copy")
        st["publicDown"] = st.get("publicDown") or iso(now())
        return
    mp = {}
    with open(env.get("SYNC_STATE", "") + ".map.jsonl") as f:
        for line in f:
            r = json.loads(line)
            mp[r["private"]] = r["public"]
    for u in pend:
        t = st["slots"][str(u["slot"])]
        if t.get("landedSha") in mp:
            t["public"], t["publicSha"] = "done", mp[t["landedSha"]]
    if st.pop("publicDown", None):
        notify(st, "public copy is back: " + ", ".join(f"update {u['slot']}" for u in pend) + " published")
    say(f"public copy: slots {[u['slot'] for u in pend]} published")


def release_tick(st, s):
    for u in s["slots"]:
        t = st["slots"][str(u["slot"])]
        if t.get("release") != "pending" or t.get("public") != "done":
            continue
        n = read_notes(u["id"])
        req = {"tag": tag(u), "target": t["publicSha"], "title": f"Update {u['slot']}: {u['title']}",
               "body": with_enclave_line(s, u, n["public"]), "posters": [f"{tag(u)}.png", f"{tag(u)}-wide.png"]}
        code, out = run(sudo(os.path.join(CFG["SBIN"], "subrosa-release-ghrelease")), inp=json.dumps(req), timeout=300)
        if code:
            t["releaseTries"] = t.get("releaseTries", 0) + 1
            say(f"GitHub Release {tag(u)} failed (exit {code}), retried next pass: {out.strip()[-200:]}")
            notify(st, f"GITHUB RELEASE FAILED for {tag(u)} (the update itself is out; retried every pass): {out.strip()[-200:]}",
                   key="gh-release")
            return  # keep Releases in order; the next pass retries this one first
        t["release"], t["releaseUrl"] = "done", out.strip().splitlines()[-1][:200]


def announce_tick(st, s):
    """The release announcer: after each GitHub Release, post the square poster with the Release link to the team
    Telegram group, then the wide X poster (root wrapper subrosa-release-announce; the runner never sees the token).
    The wrapper prefers the unnumbered Telegram set in POSTERS_DIR/telegram/ and says when it used the numbered one.
    In slot order, once per slot; a failure alerts once per cause and is retried first on the next pass."""
    for u in s["slots"]:
        t = st["slots"][str(u["slot"])]
        if t.get("release") != "done" or t.get("announce") == "done":
            continue
        url = t.get("releaseUrl", "")
        req = {"tag": tag(u), "caption": f"Update {u['slot']} of {len(s['slots'])}: {u['title']}\n\n{url}",
               "wide_caption": f"Wide poster for X. Update {u['slot']}: {u['title']} {url}"}
        code, out = run(sudo(os.path.join(CFG["SBIN"], "subrosa-release-announce")), inp=json.dumps(req), timeout=180)
        if code:
            t["announceTries"] = t.get("announceTries", 0) + 1
            say(f"Telegram poster {tag(u)} failed (exit {code}), retried next pass: {out.strip()[-200:]}")
            notify(st, f"TELEGRAM POSTER FAILED for {tag(u)} (the update itself is out; retried every pass): {out.strip()[-200:]}",
                   key="tg-announce")
            return
        if "poster set: numbered" in out:  # log only: the announcement went out, with the GitHub (numbered) poster
            say(f"Telegram poster {tag(u)} used the numbered set: no {tag(u)}.png in POSTERS_DIR/telegram yet")
        t["announce"] = "done"


# ---------------------------------------------------------------- enclave batches (D86)
class BatchHeld(Exception):
    pass


DIGEST_RE = re.compile(r"subrosa-enclave@(sha256:[0-9a-f]{64})")


def touches_image(files):
    return any(f in IMAGE_INPUTS or (p.endswith("/") and f.startswith(p)) for f in files or [] for p in IMAGE_INPUTS)


def batch_period():
    return dt.timedelta(seconds=int(CFG["ENCLAVE_BATCH_SECONDS"]))


def next_batch_at(s, t):
    """The first batch time at or after t: launch + k * period, k >= 1 (the first batch is one period after launch)."""
    t0, p = parse(s["launchAt"]), batch_period()
    k = max(1, -((t0 - t) // p))  # ceil((t - t0) / p), at least 1
    return t0 + p * k


def enclave_line(s, u):
    if not s or CFG.get("ENCLAVE_BATCH", "1") != "1" or not touches_image(u.get("files")) or not u.get("at"):
        return ""
    at = next_batch_at(s, parse(u["at"]))
    return f"The enclave part of this update goes live in the next enclave batch at {at.strftime('%H:%M')} UTC."


def with_enclave_line(s, u, text):
    line = enclave_line(s, u)
    if not line or line in (text or ""):
        return text
    return f"{text.rstrip()}\n\n{line}" if text and text.strip() else line


def batch_log(msg):
    say(f"enclave batch: {msg}")
    with open(path("log/enclave-batch.log"), "a") as f:
        f.write(f"{iso(now())} {msg}\n")


def base_public(s):
    """The public sha the live CVM was built from: ENCLAVE_BASE_PUBLIC, else the public copy of the schedule base."""
    if CFG.get("ENCLAVE_BASE_PUBLIC"):
        return CFG["ENCLAVE_BASE_PUBLIC"]
    m = sync_env().get("SYNC_STATE", "") + ".map.jsonl"
    try:
        with open(m) as f:
            for line in f:
                r = json.loads(line)
                if r.get("private") == s.get("base"):
                    return r.get("public")
    except (OSError, ValueError):
        pass
    return None


def enclave_call(req):
    code, out = run(sudo(os.path.join(CFG["SBIN"], "subrosa-release-enclave")), inp=json.dumps(req), timeout=300)
    if code:
        raise Transient(f"subrosa-release-enclave {req['action']} failed (exit {code}): {out.strip()[-200:]}")
    return out.strip().splitlines()[-1] if out.strip() else ""


def pinned_compose(sha, digest):
    """The public tree's app/compose.yaml with every enclave image pinned to digest (the runner's copy, not a commit)."""
    text = git("show", f"{sha}:app/compose.yaml", cwd=CFG["PUBLIC_MIRROR"])
    if not DIGEST_RE.search(text or ""):
        raise BatchHeld(f"app/compose.yaml at {sha[:12]} names no subrosa-enclave@sha256 image")
    return DIGEST_RE.sub(f"subrosa-enclave@{digest}", text) + "\n"


def write_file(p, text):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p + ".tmp", "w") as f:
        f.write(text)
    os.chmod(p + ".tmp", 0o644)  # readable by every service user (crypto-release-hardening#2)
    os.replace(p + ".tmp", p)


def phala_upgrade(compose):
    # the box always runs private main's copy; the sandbox and the tests may point it elsewhere
    script = os.path.join(CFG["REPO"], CFG["PHALA_DEPLOY"] if sandbox() else DEFAULTS["PHALA_DEPLOY"])
    d = CFG["ENCLAVE_DIR"]
    env = dict(os.environ, SUBROSA_PHALA_COMPOSE=compose, SUBROSA_DEPLOYMENTS_DIR=d, SUBROSA_OUT_DIR=os.path.join(d, "out"),
               SUBROSA_PHALA_DIR=os.path.join(d, "phala"), PHALA_IMAGE_REPO=CFG["ENCLAVE_IMAGE_REPO"], PHALA_NPX=CFG["NPX"],
               PHALA_CURL=CFG["CURL"], PATH=":".join([os.path.dirname(CFG["NPX"]), os.path.dirname(CFG["NODE"]), "/usr/bin:/bin"]))
    code, out = run(["/bin/bash", script, "--upgrade"], cwd=CFG["REPO"], env=env, timeout=int(CFG["ENCLAVE_UPGRADE_TIMEOUT"]))
    with open(path("log/enclave-batch.log"), "a") as f:
        f.write(f"--- {iso(now())} phala-deploy.sh --upgrade {compose}\n{out}\nexit {code}\n")
    return code, out


def enclave_tick(st, s):
    if CFG.get("ENCLAVE_BATCH", "1") != "1":
        return
    e = st.setdefault("enclave", {})
    t, t0, p = now(), parse(s["launchAt"]), batch_period()
    if t < t0 + p and not e.get("batch"):
        return
    k = int((t - t0) // p)
    try:
        if not e.get("batch"):
            if e.get("window") == k:
                return  # one batch attempt per window (done, skipped or held)
            opened = t0 + p * k
            if (t - opened) < dt.timedelta(minutes=int(CFG["ENCLAVE_PUBLIC_WAIT_MINUTES"])):
                due = [u["slot"] for u in s["slots"] if parse(u["at"]) <= opened
                       and (st["slots"][str(u["slot"])]["status"] in ("pending", "in_progress")
                            or st["slots"][str(u["slot"])].get("public") == "pending")]
                if due:
                    say(f"enclave batch {iso(opened)} waits for updates {due} to be out and public")
                    return
            tip = git("rev-parse", "--verify", "main^{commit}", cwd=CFG["PUBLIC_MIRROR"])
            base = e.get("builtPublic") or base_public(s)
            e["window"] = k
            if not base:
                raise BatchHeld("no baseline: the public sha the live enclave was built from is unknown (set ENCLAVE_BASE_PUBLIC)")
            changed = git("diff", "--name-only", base, tip, "--", *IMAGE_INPUTS, cwd=CFG["PUBLIC_MIRROR"]).split()
            if not changed:
                e["lastSkip"] = iso(t)
                batch_log(f"window {iso(opened)}: skipped, no image input changed in {base[:12]}..{tip[:12]}")
                return
            e["batch"] = {"window": k, "publicSha": tip, "from": base, "changed": changed[:30], "phase": "dispatch", "startedAt": iso(t)}
            batch_log(f"window {iso(opened)}: {len(changed)} image input(s) changed in {base[:12]}..{tip[:12]}, building {tip[:12]}")
        b = e["batch"]
        if b["phase"] == "dispatch":
            enclave_call({"action": "dispatch", "sha": b["publicSha"]})
            b.update(phase="build", dispatchedAt=iso(now()))
            batch_log(f"dispatched enclave-image for {b['publicSha'][:12]}")
            return  # the build takes minutes: read it on the next passes
        if b["phase"] == "build":
            late = (now() - parse(b["dispatchedAt"])) > dt.timedelta(minutes=int(CFG["ENCLAVE_BUILD_DEADLINE_MINUTES"]))
            try:
                out = enclave_call({"action": "run", "sha": b["publicSha"]})
            except Transient as x:  # a GitHub hiccup while polling: read again next pass, until the deadline
                if late:
                    raise BatchHeld(f"cannot read the image build of {b['publicSha'][:12]}: {x}")
                say(f"enclave batch: {x}; read again next pass")
                return
            r = json.loads(out) if out.startswith("{") else None
            if not r or r.get("status") != "completed":
                if late:
                    raise BatchHeld(f"the image build of {b['publicSha'][:12]} did not finish in {CFG['ENCLAVE_BUILD_DEADLINE_MINUTES']} min")
                return
            if r.get("conclusion") != "success":
                raise BatchHeld(f"the image build of {b['publicSha'][:12]} ended {r.get('conclusion')} (run {r.get('id')})")
            digest = enclave_call({"action": "digest", "sha": b["publicSha"], "run": int(r["id"])})
            if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
                raise BatchHeld(f"run {r.get('id')} gave no digest")
            b.update(phase="upgrade", runId=r["id"], digest=digest)
            batch_log(f"built {b['publicSha'][:12]} in run {r['id']}: {digest}")
        d = CFG["ENCLAVE_DIR"]
        live, nxt = os.path.join(d, "compose.yaml"), os.path.join(d, "compose.next.yaml")
        if not os.path.exists(live) and b.get("from"):  # first batch: the live CVM runs the baseline tree's pinned compose
            base_text = git("show", f"{b['from']}:app/compose.yaml", cwd=CFG["PUBLIC_MIRROR"], ok=True) or ""
            if DIGEST_RE.search(base_text):
                write_file(live, base_text + "\n")
        cur = DIGEST_RE.search(open(live).read()) if os.path.exists(live) else None
        if cur and cur.group(1) == b["digest"]:
            done(st, e, b, k, None, "image unchanged (same digest), no upgrade needed")
            return
        write_file(nxt, pinned_compose(b["publicSha"], b["digest"]))
        code, out = phala_upgrade(nxt)
        if code == 0:
            m = re.search(r"^UPGRADED composeHash=(\S+) digest=(\S+)$", out, re.M)
            if not m or m.group(2) != b["digest"]:
                raise BatchHeld("phala-deploy.sh --upgrade passed without its UPGRADED line for this digest")
            os.replace(nxt, live)
            done(st, e, b, k, m.group(1), "enclave upgraded")
            return
        last = (out.strip().splitlines() or [f"exit {code}"])[-1][:240]
        if code != 3:
            raise BatchHeld(f"upgrade stopped before anything was sent (the old enclave is untouched): {last}")
        if cur:  # sent and a check failed: put the previous compose back (same mode, same checks)
            rc, rout = phala_upgrade(live)
            back = "the previous image is back and healthy" if rc == 0 else \
                f"PUTTING THE PREVIOUS IMAGE BACK FAILED too: {(rout.strip().splitlines() or ['exit %d' % rc])[-1][:200]}"
        else:
            back = "no previous compose copy to put back"
        raise BatchHeld(f"upgrade sent and a check failed: {last}; {back}")
    except Exception as x:  # noqa: BLE001 - any failure holds the batch; it must never stop the release line
        b = e.pop("batch", None) or {}
        e["window"] = k if not b else max(k, b.get("window", k))
        nxt_at = t0 + p * (e["window"] + 1)
        e["held"] = {"window": e["window"], "at": iso(now()), "reason": str(x)[:400], "publicSha": b.get("publicSha")}
        e.setdefault("history", []).append(dict(e["held"], result="held"))
        batch_log(f"HELD: {x}")
        notify(st, f"ENCLAVE BATCH HELD: {x}. The running enclave keeps running; no other try before the next window "
                   f"at {zones(nxt_at)}. Log: {path('log/enclave-batch.log')}", key="enclave-batch", every=60)
        nxt = os.path.join(CFG["ENCLAVE_DIR"], "compose.next.yaml")
        if os.path.exists(nxt):
            os.remove(nxt)


def done(st, e, b, k, compose_hash, what):
    rec = {"window": b["window"], "at": iso(now()), "publicSha": b["publicSha"], "digest": b["digest"], "runId": b.get("runId"),
           "composeHash": compose_hash, "result": "done", "changed": b.get("changed", [])[:30]}
    e.update(window=max(k, e.get("window", k)), builtPublic=b["publicSha"], digest=b["digest"], composeHash=compose_hash or e.get("composeHash"), lastBatch=rec)
    e.pop("batch", None)
    e.pop("held", None)
    e.setdefault("history", []).append(rec)
    batch_log(f"DONE window {b['window']}: {what}; public {b['publicSha'][:12]} digest {b['digest']} composeHash {compose_hash or '-'}")
    notify(st, f"Enclave batch done: {what}. Public {b['publicSha'][:12]}, image {b['digest'][:19]}, composeHash {compose_hash or 'unchanged'}.")


# ---------------------------------------------------------------- the pass
class locked:
    def __enter__(self):
        os.makedirs(CFG["STATE_DIR"], exist_ok=True)
        self.f = open(path("run.lock"), "w")
        try:
            fcntl.flock(self.f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("another pass holds the lock")
        return self

    def __exit__(self, *a):
        fcntl.flock(self.f, fcntl.LOCK_UN)
        self.f.close()


def cmd_tick(_a):
    os.umask(0o022)
    try:
        guard()
    except Refused as e:
        print(f"refused: {e}")
        return 3
    with locked():
        try:
            return tick_pass()
        except OSError as e:
            return io_alarm(e)


def io_alarm(e):
    """The pass could not read or write its own files (disk full, read-only, I/O error). Nothing was switched (every
    save is atomic and comes before the step it records), so the next pass resumes. The state cannot hold an alert,
    so send it straight to the notifier, at most once an hour (stamped on a marker's mtime, which needs no space)."""
    msg = f"RELEASE RUNNER cannot write its state, releases wait (disk full?): {e}"
    print(msg, flush=True)
    marker = path("io-alert")
    try:
        if os.path.exists(marker) and 0 <= now().timestamp() - os.stat(marker).st_mtime < 3600:
            return 1
    except OSError:
        pass
    run(sudo(os.path.join(CFG["SBIN"], "subrosa-release-notify")), inp=msg, timeout=60)
    try:
        if not os.path.exists(marker):
            open(marker, "a").close()
        os.utime(marker, (now().timestamp(), now().timestamp()))
    except OSError:
        pass
    return 1


def git_running(proc="/proc"):
    """A live git of this user (zombies excluded: a finished background auto-gc whose parent is gone stays a zombie
    until reaped, and it holds nothing). Reads /proc on Linux; elsewhere asks pgrep."""
    if not os.path.isdir(proc):
        return run(["pgrep", "-u", str(os.getuid()), "-x", "git"], timeout=30)[0] == 0
    for d in os.listdir(proc):
        if not d.isdigit():
            continue
        try:
            with open(os.path.join(proc, d, "stat")) as f:
                st = f.read()
            if st[st.index("(") + 1:st.rindex(")")] == "git" and st[st.rindex(")") + 2] != "Z" \
                    and os.stat(os.path.join(proc, d)).st_uid == os.getuid():
                return True
        except (OSError, ValueError, IndexError):
            continue
    return False


def clean_stale_locks():
    """A pass killed inside git (OOM, reboot, kill -9) leaves *.lock files, and every later pass then fails the same git
    step forever. Under the run lock, with no git of this user running, remove locks older than 10 minutes in the
    release repo (its worktrees included) and the public mirror, and name each one in the log (incident 43)."""
    if git_running():
        return []
    gone = []
    for top in (os.path.join(CFG["REPO"], ".git"), CFG.get("PUBLIC_MIRROR") or ""):
        if not top or not os.path.isdir(top):
            continue
        for d, dirs, files in os.walk(top):
            dirs[:] = [x for x in dirs if x != "objects"]
            for f in files:
                p = os.path.join(d, f)
                try:
                    if f.endswith(".lock") and time.time() - os.stat(p).st_mtime > 600:
                        os.remove(p)
                        gone.append(p)
                except OSError:
                    pass
    for p in gone:
        say(f"removed a stale git lock (older than 10 min, no git running): {p}")
    return gone


def tick_pass():
    s, st = schedule(), load("state.json", {})
    clean_stale_locks()
    if os.path.exists(path("PAUSE")):
        why = open(path("PAUSE")).read().strip()
        if not why.startswith(HAND_PAUSE):  # a hand pause was announced by `pause`; nobody must act on it
            notify(st, "Releases are PAUSED: " + (why or "a PAUSE file with no reason") + "\nIn plain words: no new update "
                   "goes out until someone resumes. Users: the updates already out stay live. Who acts: the owner reads "
                   "the reason, fixes it, then runs subrosa-release-resume. Reminder at most once an hour.", key="paused")
        flush_outbox(st)
        save("state.json", st)
        say("paused")
        return 0
    try:
        fetch()
    except Transient as e:
        notify(st, f"Release runner cannot fetch (retried every pass): {e}", key="fetch")
        flush_outbox(st)
        save("state.json", st)
        say(f"fetch failed: {e}")
        return 0
    u = next((x for x in s["slots"] if st["slots"][str(x["slot"])]["status"] == "in_progress"), None)
    why = "resuming an update in progress"
    if not u:
        u, why = next_due(st, s)
    if u:
        release_one(st, s, u)
    else:
        say(f"no release this pass: {why}")
    for fn in (public_tick, release_tick, announce_tick, enclave_tick):
        try:
            fn(st, s)
        except (Transient, OSError) as e:
            say(f"{fn.__name__} failed, retried next pass: {e}")
        save("state.json", st)
    flush_outbox(st)
    save("state.json", st)
    write_status(s, st)
    return 0


# ---------------------------------------------------------------- owner commands
def write_status(s, st):
    with open(path("status.txt"), "w") as f:
        f.write(status_text(s, st))


def status_text(s, st):
    armed = os.path.exists(REAL_FLAG)
    lines = [f"now {iso(now())} (UTC)  launch {s['launchAt']}  every {s.get('slotMinutes')} min  "
             f"armed-flag {'present' if armed else 'ABSENT'}  {'PAUSED' if os.path.exists(path('PAUSE')) else 'running'}",
             f"queue {s['base'][:10]}..{s['queueTip'][:10]}  outbox {len(st.get('outbox', []))}"]
    counts = {}
    for u in s["slots"]:
        t = st["slots"][str(u["slot"])]
        counts[t["status"]] = counts.get(t["status"], 0) + 1
        extra = ""
        if t["status"] == "released":
            extra = f"main {t['landedSha'][:8]} public {t.get('publicSha', t.get('public'))[:8]} release {t.get('release')}"
        elif t.get("waitingOn"):
            extra = "waits on slot " + ", ".join(map(str, t["waitingOn"]))
        elif t.get("reason") or t.get("lastError"):
            extra = (t.get("reason") or t.get("lastError"))[:90]
        at = u["at"].replace("T", " ")[:16] + "Z"
        lines.append(f"{u['slot']:>3} {at} {u['id']:<4} {t['status']:<15} {extra}")
    lines.append("totals: " + ", ".join(f"{k} {v}" for k, v in sorted(counts.items())))
    e = st.get("enclave") or {}
    if CFG.get("ENCLAVE_BATCH", "1") == "1" and s.get("launchAt"):
        nb = next_batch_at(s, now())
        state = (f"in progress ({e['batch']['phase']}, public {e['batch']['publicSha'][:10]})" if e.get("batch")
                 else f"HELD: {e['held']['reason'][:80]}" if e.get("held")
                 else f"last {e['lastBatch']['at']} public {e['lastBatch']['publicSha'][:10]}" if e.get("lastBatch") else "none yet")
        lines.append(f"enclave batch: {state}; next window {iso(nb)}")
    return "\n".join(lines) + "\n"


def cmd_status(_a):
    print(status_text(schedule(), load("state.json", {})), end="")


def cmd_hold(a):
    with locked():
        st = load("state.json", {})
        t = st["slots"][a["slot"]]
        if t["status"] != "pending":
            raise SystemExit(f"refused: slot {a['slot']} is {t['status']}")
        t.update(status="held", reason="held by hand: " + (a.get("reason") or "no reason given"), heldAt=iso(now()))
        save("state.json", st)
        owner_post(st, f"Update {a['slot']} held by hand; updates that need it wait. In plain words: it will not go out "
                       f"until someone puts it back (subrosa-release-resume {a['slot']}); the other updates keep their "
                       "times. Users: not affected.")
        save("state.json", st)
        print(f"slot {a['slot']} held")


def cmd_resume(a):
    with locked():
        st = load("state.json", {})
        if a.get("slot"):
            t = st["slots"][a["slot"]]
            if t["status"] not in ("held", "rolled_back"):
                raise SystemExit(f"refused: slot {a['slot']} is {t['status']} (resume takes held or rolled_back)")
            for k in ("reason", "heldAt", "revertSha", "lastError", "transient"):
                t.pop(k, None)
            t.update(status="pending", attempts=0, done=[])
            for k in ("frontendSince", "sitePre", "frontend"):
                t.pop(k, None)
            print(f"slot {a['slot']} pending again")
            owner_post(st, f"Update {a['slot']} is back in line after a hold. Next: {next_line(schedule(), st)}.")
        elif os.path.exists(path("PAUSE")):
            bad = [k for k, t in st["slots"].items() if t["status"] == "rollback_failed"]
            if bad:
                raise SystemExit(f"refused: slot(s) {', '.join(bad)} in rollback_failed; resolve them first")
            os.remove(path("PAUSE"))
            st.get("alerts", {}).pop("paused", None)
            print("unpaused")
            owner_post(st, f"Resumed. Next: {next_line(schedule(), st)}.")
        else:
            print("not paused: nothing to resume")
        save("state.json", st)


HAND_PAUSE = "paused by hand"


def cmd_pause(a):
    """Pause on purpose (an owner fix, the token address): announced before it starts, one post, no hourly reminder."""
    with locked():
        if os.path.exists(path("PAUSE")):
            print("already paused: nothing changed")
            return 0
        reason = re.sub(r"[^A-Za-z0-9 .,:_/-]", "", a.get("reason") or "")[:200].strip()
        with open(path("PAUSE"), "w") as f:
            f.write(f"{HAND_PAUSE} at {iso(now())}: {reason or 'no reason given'}\n")
        st = load("state.json", {})
        s = schedule()
        u = next((x for x in s["slots"] if st.get("slots", {}).get(str(x["slot"]), {}).get("status") == "pending"), None)
        nxt = (f"Next: Update {u['slot']} stays at {zones(u['at'])}." if u and parse(u["at"]) > now()
               else "Next: the waiting update goes out as soon as we resume." if u else "No update is waiting.")
        owner_post(st, f"Short planned pause{' to ship ' + reason if reason else ''}. Nothing is broken and nobody is "
                       f"affected. {nxt}")
        save("state.json", st)
        print("paused")


def cmd_schedule_post(a):
    """Print the team's schedule post from this server's queue, save it to STATE_DIR/schedule-post.txt; `post` sends it."""
    s, st = schedule(), load("state.json", {})
    chunks = schedule_post(s, st)
    text = "\n\n----- next message -----\n\n".join(chunks)
    with open(path("schedule-post.txt"), "w") as f:
        f.write(text + "\n")
    if a.get("post"):
        with locked():
            st = load("state.json", {})
            for c in chunks:
                owner_post(st, c)
            save("state.json", st)
    else:
        print(text)
        print(f"(saved to {path('schedule-post.txt')}; nothing was posted)")


def cmd_resolve(a):
    with locked():
        st = load("state.json", {})
        t = st["slots"][a["slot"]]
        if t["status"] != "rollback_failed" or a["to"] not in ("released", "rolled_back"):
            raise SystemExit("refused: resolve takes a rollback_failed slot and released|rolled_back")
        t["status"] = a["to"]
        if a["to"] == "released":  # kept after a failed rollback: it is out, so it gets its Release and its post
            t.update(releasedAt=iso(now()), public="pending", release="pending")
            s = schedule()
            u = next(x for x in s["slots"] if str(x["slot"]) == a["slot"])
            n = read_notes(u["id"])
            notify(st, f"Update {u['slot']} of {len(s['slots'])}: {u['title']}\n\n{n['telegram'] or n['public']}\n\n"
                       f"https://github.com/{CFG['GH_REPO']}/releases/tag/{tag(u)}")
        save("state.json", st)
        print(f"slot {a['slot']} resolved as {a['to']}")


def main(argv):
    global CFG
    CFG = load_conf()
    if not argv:
        print(__doc__)
        return 2
    cmd, rest = argv[0], argv[1:]
    a = {}
    i = 0
    while i < len(rest):
        if rest[i].startswith("--"):
            a[rest[i]] = rest[i + 1]
            i += 2
        else:
            a.setdefault("_pos", []).append(rest[i])
            i += 1
    pos = a.get("_pos", [])
    if cmd == "pause":
        a["reason"] = " ".join(pos)
    if cmd == "schedule-post":
        if pos not in ([], ["post"]):
            raise SystemExit("usage: release.py schedule-post [post]")
        a["post"] = pos == ["post"]
    if cmd in ("hold", "resume", "resolve"):
        if pos and not re.fullmatch(r"[1-9]\d?", pos[0]):
            raise SystemExit("refused: slot must be a number 1-99")
        a["slot"] = pos[0] if pos else None
        a["reason"] = " ".join(pos[1:]) if cmd == "hold" else None
        a["to"] = pos[1] if cmd == "resolve" and len(pos) > 1 else None
        if cmd != "resume" and not a["slot"]:
            raise SystemExit(f"usage: release.py {cmd} SLOT ...")
    fn = {"tick": cmd_tick, "status": cmd_status, "init": cmd_init, "set-times": cmd_set_times,
          "hold": cmd_hold, "resume": cmd_resume, "resolve": cmd_resolve, "pause": cmd_pause,
          "schedule-post": cmd_schedule_post}.get(cmd)
    if not fn:
        print(__doc__)
        return 2
    return fn(a) or 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
