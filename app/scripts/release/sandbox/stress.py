#!/usr/bin/env python3
"""Sandbox only (root, inside the container after setup.sh): drive the REAL runner over the whole queue with a fake
clock, exactly as the systemd unit runs it (ExecStart and Environment parsed from the unit file), and check the rules.

  stress.py clean     72 updates, no failures: all released in slot order
  stress.py inject    the same queue with injected failures (gate, queue fetch, private push, crash after push,
                      public push, GitHub Release API, Telegram, failed rollback, good rollback, a held dependency)
Writes /out/<scenario>-summary.txt (PASS/FAIL per check) and /out/<scenario>-status.txt."""
import hashlib, json, os, re, shutil, subprocess, sys, urllib.request

SC = sys.argv[1]
H = "/var/lib/subrosa-release"
ST = H + "/state"
REPO = H + "/backend"
PRIV, PUB = "/srv/zz" + "sbxowner/subrosa-backend.git", "/srv/zzpubowner/subrosa.git"  # never spelled whole (setup.sh)
SRC = "/src/app/scripts/release"
PORT = int(os.environ.get("PORT", "48810"))
LAUNCH = "2026-12-01T15:00:00Z"
FLAG = "/etc/subrosa-release/ALLOW_REAL_RELEASE"
OUT = "/out"
results = []
os.makedirs(OUT, exist_ok=True)
logf = open(f"{OUT}/{SC}-passes.log", "w")


def sh(cmd, user=None, env=None, inp=None):
    if user:
        cmd = ["runuser", "-u", user, "--"] + cmd
    p = subprocess.run(cmd, capture_output=True, text=True, env=env, input=inp)
    return p.returncode, p.stdout + p.stderr


def check(name, ok, evidence):
    results.append(f"{'PASS' if ok else 'FAIL'} {name} | {evidence}")
    print(results[-1], flush=True)


def unit():
    env, cmd = {}, None
    for line in open(SRC + "/systemd/subrosa-release.service"):
        line = line.strip()
        if line.startswith("Environment="):
            k, v = line[len("Environment="):].split("=", 1)
            env[k] = v
        if line.startswith("ExecStart="):
            cmd = line[len("ExecStart="):].split()
    return env, cmd


UENV, UCMD = unit()


def iso_at(minutes):
    import datetime as dt
    t = dt.datetime(2026, 12, 1, 15, 0, tzinfo=dt.timezone.utc) + dt.timedelta(minutes=minutes)
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def tick(minutes, armed=True, conf=None):
    env = {"PATH": "/usr/bin:/bin", **UENV, "SUBROSA_NOW": iso_at(minutes)}
    if not armed:
        env.pop("SUBROSA_RELEASE_ARMED")
    if conf:
        env["SUBROSA_RELEASE_CONF"] = conf
    code, out = sh(["env", "-i", *[f"{k}={v}" for k, v in env.items()], *UCMD], user="subrosa-release")
    logf.write(f"=== pass at {env['SUBROSA_NOW']} exit {code}\n{out}\n")
    logf.flush()
    return code, out


def state():
    return json.load(open(ST + "/state.json"))


def sched():
    return json.load(open(ST + "/schedule.json"))


def ctl(path, obj=None):
    r = urllib.request.Request(f"http://127.0.0.1:{PORT}{path}", data=json.dumps(obj).encode() if obj else None,
                               method="POST" if obj else "GET", headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(r, timeout=10))


def ops(*a):
    return sh(["sudo", "-n", *a], user="subrosa-ops")


def gitc(repo, *a):
    return sh(["git", "-C", repo, *a])[1].strip()


def status_of(n):
    return state()["slots"][str(n)]["status"]


def released():
    return sum(1 for t in state()["slots"].values() if t["status"] == "released")


def file_hash(p):
    return hashlib.sha256(open(p, "rb").read()).hexdigest() if os.path.exists(p) else "-"


# ------------------------------------------------------------------ init + guards
sh(["git", "-C", REPO, "fetch", "-q", H + "/queue.git", "+refs/heads/tu-queue-final:refs/remotes/queue/tu-queue-final"], user="subrosa-release")
base = gitc(REPO, "merge-base", "origin/main", "refs/remotes/queue/tu-queue-final")
code, out = sh(["env", f"SUBROSA_RELEASE_CONF=/etc/subrosa-release/paths.conf", "python3", "/opt/subrosa-release/release.py", "init",
                "--order", "/seed/docs/tech-updates/live-launch/RELEASE-ORDER-ELYSIUM.md", "--notes", H + "/notes",
                "--base", base, "--queue", "refs/remotes/queue/tu-queue-final", "--launch-at", LAUNCH,
                "--needs", SRC + "/needs.json"], user="subrosa-release")
check("init builds the 72-slot schedule from the order, the notes and the queue", code == 0 and "72 slots" in out, out.strip()[-160:])
S = sched()
N = len(S["slots"])
sched_title = {u["slot"]: u["title"] for u in S["slots"]}
seed_priv, seed_pub = gitc(PRIV, "rev-parse", "main"), gitc(PUB, "rev-parse", "main")
# the public copy may lag the seed main (private commits not yet published): count private commits from the last
# synced one, so a lag is neither a "leak" nor an extra public commit
seed_synced = json.load(open(H + "/sync/public-state.json"))["privateSha"]
lag = int(gitc(PRIV, "rev-list", "--count", "--first-parent", f"{seed_synced}..{seed_priv}") or 0)

if SC == "clean":
    h0 = file_hash(ST + "/state.json")
    code, out = tick(0)
    check("#3 no flag file: the unit's pass refuses, nothing touched",
          code == 3 and "not armed" in out and file_hash(ST + "/state.json") == h0 and gitc(PRIV, "rev-parse", "main") == seed_priv,
          f"exit {code}: {out.strip()[:120]}")
    open(FLAG, "w").close()
    code, out = tick(0, armed=False)
    check("#3 flag present but SUBROSA_RELEASE_ARMED unset (a test or agent shell): refused", code == 3 and "not armed" in out, out.strip()[:120])
    for key, val in (("GH_API", "https://api.github.com"), ("PUBLIC_REMOTE", "git@github.com:someone/subrosa.git"),
                     ("TG_API", "https://api.telegram.org")):
        c = open("/etc/subrosa-release/paths.conf").read()
        open("/tmp/real.conf", "w").write(re.sub(rf"^{key}=.*$", f"{key}={val}", c, flags=re.M))
        os.chmod("/tmp/real.conf", 0o644)
        code, out = tick(0, conf="/tmp/real.conf")
        check(f"#3 SANDBOX=1 with a real {key}: refused before any work", code == 3 and "not local" in out, out.strip()[:140])
    c = open("/etc/subrosa-release/paths.conf").read()
    open("/tmp/real.conf", "w").write(c.replace("SANDBOX=1", "SANDBOX=0"))
    code, out = tick(0, conf="/tmp/real.conf")
    check("#3 fake clock outside the sandbox: refused", code == 3 and "fake clock" in out, out.strip()[:140])
    os.remove(FLAG)
    code, out = sh(["python3", "/opt/subrosa-release/release.py", "set-times", "--launch-at", "2026-12-01T16:00:00+01:00"], user="subrosa-release")
    check("#14 a non-UTC launch time is refused", code != 0 and "not a UTC time" in out, out.strip()[:120])
    code, out = ops("/usr/local/sbin/subrosa-release-move-launch", "2026-12-01T16:00:00Z")
    code2, st_out = ops("/usr/local/sbin/subrosa-release-status")
    check("#14 move-launch (ops, sudo-rs) moves every slot, status prints UTC slot times",
          code == 0 and " 1 2026-12-01 16:00Z" in st_out and "72 2026-12-04 15:00Z" in st_out, out.strip()[-120:])
    ops("/usr/local/sbin/subrosa-release-move-launch", LAUNCH)
    code, st_out = ops("/usr/local/sbin/subrosa-release-status")
    check("#14 moved back: slot 1 15:00Z, slot 24 2026-12-02 14:00Z, slot 72 2026-12-04 14:00Z",
          " 1 2026-12-01 15:00Z" in st_out and " 24 2026-12-02 14:00Z" in st_out and "72 2026-12-04 14:00Z" in st_out,
          "; ".join(l for l in st_out.splitlines() if re.match(r"^\s*(1|24|72) ", l)))
    code, out = sh(["sudo", "-n", "/usr/local/sbin/subrosa-release-status"], user="subrosa-release")
    check("sudoers: the runner user cannot run the ops wrappers", code != 0, out.strip()[:100])
    code, out = sh(["cat", "/etc/subrosa-release/env"], user="subrosa-release")
    check("the runner user cannot read the token file", code != 0, out.strip()[:100])
    code, out = sh(["sudo", "-n", "/usr/local/sbin/subrosa-release-notify", "x"], user="subrosa-release", inp="x")
    check("sudoers: the notify wrapper takes no arguments", code != 0, out.strip()[:100])

open(FLAG, "w").close()  # sandbox arming (the container's own /etc)

# ------------------------------------------------------------------ the queue
inject = {}
X = None
if SC == "inject":
    # the held-dependency case: X has a dependant at X+1 and an independent X+2
    for u in S["slots"][11:]:
        x = u["slot"]
        if x + 2 > N or x in (20, 25, 26, 27, 30, 35, 40, 45):
            continue
        n1, n2 = S["slots"][x]["needs"], S["slots"][x + 1]["needs"]
        if x in n1 and x not in n2 and x + 1 not in n2:
            X = x
            break
    inject = {"gate": {"3": 2, str(X): 3}, "push_private": {"7": 3}, "crash_after_push": {"20": 1},
              "postcheck": {"40": 1, "45": 1}}
    json.dump(inject, open(ST + "/inject.json", "w"))
    shutil.chown(ST + "/inject.json", "subrosa-release")
    print(f"held-dependency slot X={X}", flush=True)

minutes, passes, leak, ev = 1, 0, [], {}
order = []
while released() < N and passes < 400:
    passes += 1
    st = state()
    rel = {int(k) for k, t in st["slots"].items() if t["status"] == "released"}
    if SC == "inject":
        if 6 not in rel and 5 in rel and "q6" not in ev:  # queue unreachable for two passes before slot 6
            os.rename(H + "/queue.git", H + "/queue.git.off"); ev["q6"] = passes
        elif ev.get("q6") and passes == ev["q6"] + 2 and os.path.exists(H + "/queue.git.off"):
            os.rename(H + "/queue.git.off", H + "/queue.git")
        if 24 in rel and "pub" not in ev:
            open(PUB + "/reject-all", "w").close(); ev["pub"] = passes
        elif ev.get("pub") and 27 in rel and os.path.exists(PUB + "/reject-all"):
            ev["pubPendingAt27"] = [k for k in (25, 26, 27) if st["slots"][str(k)].get("public") == "pending"]
            os.remove(PUB + "/reject-all")
        if 29 in rel and "gh" not in ev:
            ctl("/_ctl/fail", {"prefix": "/repos", "count": 4, "code": 500}); ev["gh"] = passes
        if 34 in rel and "tg" not in ev:
            ctl("/_ctl/fail", {"prefix": "/bot", "count": 6, "code": 502}); ev["tg"] = passes
        if 39 in rel and "rr" not in ev:
            open(PRIV + "/reject-reverts", "w").close(); ev["rr"] = passes
    code, out = tick(minutes)
    if code == 9:
        ev["crashPass"] = passes
    minutes += 31
    st = state()
    for k, t in st["slots"].items():
        if t["status"] == "released" and int(k) not in order:
            order.append(int(k))
    npub = int(gitc(PUB, "rev-list", "--count", f"{seed_pub}..main") or 0)
    npriv = int(gitc(PRIV, "rev-list", "--count", f"{seed_priv}..main") or 0)
    if npub > npriv + lag:
        leak.append(passes)
    if SC == "inject":
        if X and status_of(X) == "held" and "heldX" not in ev:
            ev["heldX"] = passes
        if ev.get("heldX") and "resumeX" not in ev and status_of(X + 2) == "released":
            ev["waitX1"] = st["slots"][str(X + 1)].get("waitingOn")
            ev["statusX"] = [l for l in ops("/usr/local/sbin/subrosa-release-status")[1].splitlines() if re.match(rf"^\s*{X + 1} ", l)]
            ev["resumeX"] = ops("/usr/local/sbin/subrosa-release-resume", str(X))
        if status_of(40) == "rollback_failed" and "rf" not in ev:
            ev["rf"] = {"pause": os.path.exists(ST + "/PAUSE"), "inprog": st["slots"]["40"]["status"]}
            minutes += 5
            c, o = tick(minutes)
            ev["rfPaused"] = "paused" in o and status_of(41) == "pending"
            ev["rfResumeRefused"] = ops("/usr/local/sbin/subrosa-release-resume")
            os.remove(PRIV + "/reject-reverts")
            ev["rfResolve"] = ops("/usr/local/sbin/subrosa-release-resolve", "40", "released")
            ev["rfResume"] = ops("/usr/local/sbin/subrosa-release-resume")
        if status_of(45) == "rolled_back" and "rb" not in ev:
            ev["rb"] = {"revert": st["slots"]["45"].get("revertSha"),
                        "onRemote": gitc(PRIV, "log", "-1", "--format=%s", "main")}
            ev["rbResume"] = ops("/usr/local/sbin/subrosa-release-resume", "45")

# drain side channels
for _ in range(6):
    minutes += 31
    tick(minutes)
st, dump = state(), ctl("/_ctl/dump")
open(f"{OUT}/{SC}-status.txt", "w").write(ops("/usr/local/sbin/subrosa-release-status")[1])
open(f"{OUT}/{SC}-endpoints.json", "w").write(json.dumps(dump, indent=1))

shutil.copytree(ST + "/log", f"{OUT}/state-log", dirs_exist_ok=True)
shutil.copy(ST + "/state.json", f"{OUT}/{SC}-state.json")

# ------------------------------------------------------------------ checks
KNOWN = {int(x) for x in os.environ.get("KNOWN_HOLDS", "").split(",") if x}  # real queue defects, named in the report
REL = [s for s in range(1, N + 1) if st["slots"][str(s)]["status"] == "released"]
check(f"#12 whole queue released on Ubuntu 26.04 through the unit's own command",
      released() == N, f"{released()}/{N} released in {passes} passes; not released: "
      + ", ".join(f"{k} {t['status']}" + (f" waits on {t['waitingOn']}" if t.get("waitingOn") else "") for k, t in state()["slots"].items() if t["status"] != "released"))
if SC == "clean":
    check("all released in slot order", order == REL, f"order head {order[:8]} tail {order[-4:]}")
else:
    exp = sorted(order, key=lambda s: s)
    dev = [s for i, s in enumerate(order) if s != exp[i]]
    check("slot order kept except where the held dependency let an independent update go first",
          set(order) == set(REL) and set(dev) <= {X, X + 1, X + 2}, f"out of order only: {dev}")
landed = [st["slots"][str(s)]["landedSha"] for s in REL]
subj_main = gitc(PRIV, "log", "--first-parent", "--reverse", "--format=%s", f"{seed_priv}..main").splitlines()
check("every update landed on private main exactly once (plus the reverts and the re-release of a rolled-back update)",
      all(gitc(PRIV, "merge-base", "--is-ancestor", s, "main") == "" for s in landed)
      and len(subj_main) == len(REL) + (2 if SC == "inject" else 0), f"{len(subj_main)} new private commits")
bad = [c for c in gitc(PRIV, "rev-list", f"{seed_priv}..main").split() if sh(["git", "-C", REPO, "verify-commit", c], user="subrosa-release")[0]]
check("every runner commit on private main is signed by an allowed signer", not bad, f"unsigned: {bad[:3]}")
pub = gitc(PUB, "rev-list", f"{seed_pub}..main").split()
authors = set(gitc(PUB, "log", "--format=%an <%ae>|%cn <%ce>", f"{seed_pub}..main").splitlines())
pbad = [c for c in pub if sh(["git", "-C", PUB, "-c", f"gpg.ssh.allowedSignersFile={H}/.ssh/allowed_signers_public", "verify-commit", c])[0]]
check("crypto-tech-updates#1 real publish step (sync-public.py, every scan) ran on every released tree; one public identity, all signed",
      len(pub) <= len(subj_main) + lag and len(pub) >= len(subj_main) and len(authors) == 1 and not pbad, f"{len(pub)} public commits ({lag} seed commits not yet public), identities {len(authors)}, unsigned {len(pbad)}")
check("no code leak: the public copy never ran ahead of private main", not leak, f"passes with public > private: {leak[:5]}")
mp = {}
for line in open(H + "/sync/public-state.json.map.jsonl"):
    r = json.loads(line); mp[r["private"]] = r["public"]
check("public map covers every landed update", all(s in mp for s in landed), f"{sum(s in mp for s in landed)}/{len(REL)} released")
cl_tip = sh(["git", "-C", PUB, "show", "main:CHANGELOG.md"])[1]
heads = [int(m) for m in re.findall(r"^## Update (\d+): ", cl_tip, re.M)]
own = [s for s in REL if (lambda pc: pc and f"## Update {s}: " in sh(["git", "-C", PUB, "show", f"{pc}:CHANGELOG.md"])[1]
                          and f"## Update {s}: " not in sh(["git", "-C", PUB, "show", f"{pc}~1:CHANGELOG.md"])[1])(mp.get(st["slots"][str(s)]["landedSha"]))]
cl_log = json.load(open(ST + "/changelog.json")) if os.path.exists(ST + "/changelog.json") else []
check("crypto-tech-updates#1 public CHANGELOG.md: one '## Update N: <title>' per released update, newest first, added in the update's own signed public commit",
      sorted(heads) == REL and len(heads) == len(set(heads)) and len(own) == len(REL) and len(cl_log) == len(REL)
      and heads == [int(e["slot"]) for e in reversed(cl_log)] and all(f"## Update {s}: {sched_title[s]}" in cl_tip for s in REL),
      f"{len(heads)} headings ({len(set(heads))} distinct), {len(own)}/{len(REL)} in their own commit, {len(cl_log)} runner entries")
rels = {r["tag_name"]: r for r in dump["releases"]}
good = [t for t in (f"update-{s:02d}" for s in REL) if t in rels and len(rels[t]["assets"]) == 2
        and all(a["png"] for a in rels[t]["assets"]) and rels[t]["body"].startswith("![")
        and rels[t]["target_commitish"] == mp.get(st["slots"][str(int(t[-2:]))]["landedSha"])]
check("one GitHub Release per update with both posters, poster on top, tagged at its public commit", len(good) == len(REL), f"{len(good)}/{len(REL)} released complete")
thin = [t for t in (f"update-{s:02d}" for s in REL) if t in rels and len("".join(l for l in rels[t]["body"].splitlines() if not l.startswith(("![", "Wide poster:"))).strip()) < 20]
check("every GitHub Release body carries the update's public notes under the poster (any heading case)", not thin and len(rels) >= len(REL),
      f"{len(thin)} releases with no notes: {thin[:5]}")
ann = [int(m.group(1)) for m in (re.match(r"^Update (\d+) of 72:", t) for t in dump["messages"]) if m]
check("one Telegram announcement per released update", sorted(ann) == REL, f"{len(ann)} announcements, {len(set(ann))} distinct")
check("outbox empty at the end", not st.get("outbox"), f"{len(st.get('outbox', []))} left")
glogs = [f for f in os.listdir(ST + "/log") if f.startswith("gate-")]
gate_cmds = sum(open(f"{ST}/log/{f}").read().count("\nexit 0\n") for f in glogs)
check("gate tests ran for every update that was due and not waiting", len(glogs) == N - sum(1 for t in st["slots"].values() if t.get("waitingOn")), f"{len(glogs)} gate logs, {gate_cmds} green gate commands")
msgs = dump["messages"]

if SC == "inject":
    log = open(f"{OUT}/{SC}-passes.log").read()
    t3 = st["slots"]["3"]
    # a gate retry heals itself, so it is log only (crypto-telegram-ops: alert only when someone must act)
    check("#4 gate fails twice on slot 3: retried, never reverted, released on attempt 3, no alert for the retries",
          t3["attempts"] == 3 and "revertSha" not in t3 and "retry 2/3 next pass" in log
          and not any("Update 3 (U06) gate failed" in m for m in msgs),
          f"attempts {t3['attempts']}, alerts {sum('Update 3 (U06) gate failed' in m for m in msgs)}")
    check("#4 queue unreachable before slot 6: stays pending, retried, fetch alert, released later",
          status_of(6) == "released" and any("cannot fetch" in m for m in msgs), f"fetch alerts {sum('cannot fetch' in m for m in msgs)}")
    t7 = st["slots"]["7"]
    check("#4 private push fails 3 times on slot 7: pending, retried, one alert after the cap, then released",
          status_of(7) == "released" and sum("Update 7 (" in m and "keeps failing before the switch" in m for m in msgs) == 1,
          f"alerts {sum('Update 7 (' in m and 'keeps failing' in m for m in msgs)}")
    check("#6 crash between the private push and the state write: next pass adopts the push, no double commit",
          ev.get("crashPass") and "adopting a push that landed before the crash" in log and subj_main.count(gitc(PRIV, "log", "-1", "--format=%s", landed[19])) == 1,
          f"crash at pass {ev.get('crashPass')}")
    check("#6 public push broken over slots 25-27: those stayed private, later updates kept releasing, alerts keyed and hourly, then published",
          ev.get("pubPendingAt27") == [25, 26, 27] and 1 <= sum("PUBLIC COPY FAILED" in m for m in msgs) <= 4 and any("public copy is back" in m for m in msgs),
          f"pending at 27: {ev.get('pubPendingAt27')}, alerts {sum('PUBLIC COPY FAILED' in m for m in msgs)}")
    check("#6 GitHub Release API returns 500 x4: retried, the line kept going, alerts keyed (fewer than failures), every Release made later",
          len(good) == len(REL) and 1 <= sum("GITHUB RELEASE FAILED" in m for m in msgs) < 4 and len([f for f in dump["failed"] if "/repos" in f]) == 4,
          f"failed calls {len([f for f in dump['failed'] if '/repos' in f])}, alerts {sum('GITHUB RELEASE FAILED' in m for m in msgs)}")
    check("#6 Telegram returns 502 x6: messages kept in the outbox, nothing blocked, all delivered later",
          len([f for f in dump["failed"] if "/bot" in f]) == 6 and sorted(ann) == REL and "telegram send failed" in log,
          f"failed sends {len([f for f in dump['failed'] if '/bot' in f])}")
    rf = ev.get("rf", {})
    check("#5 post-check fails on slot 40 and the revert push is rejected: PAUSE + alert, status rollback_failed (not in_progress)",
          rf.get("pause") and rf.get("inprog") == "rollback_failed" and any("ROLLBACK INCOMPLETE" in m for m in msgs), str(rf))
    check("#5 paused runner does not loop: next pass releases nothing, resume refused until resolved",
          ev.get("rfPaused") and ev.get("rfResumeRefused", (0,))[0] != 0 and ev.get("rfResolve", (1,))[0] == 0 and ev.get("rfResume", (1,))[0] == 0,
          f"resume before resolve: {ev.get('rfResumeRefused', ('', ''))[1].strip()[:80]}")
    rb = ev.get("rb", {})
    check("rollback that works (slot 45): signed revert on private main, loud alert, resumed and re-released",
          rb.get("revert") and rb.get("onRemote", "").startswith("Revert") and any("ROLLED BACK update 45" in m for m in msgs) and status_of(45) == "released",
          str(rb)[:160])
    check(f"#7 slot {X} held after 3 red gates: slot {X + 1} (needs it) waited, slot {X + 2} (independent) released; after resume both released",
          ev.get("waitX1") == [X] and ev.get("resumeX", (1,))[0] == 0 and status_of(X) == status_of(X + 1) == "released"
          and any(f"HELD update {X} " in m for m in msgs), f"waiting {ev.get('waitX1')}; status line {ev.get('statusX')}")
    held = sorted({int(m.group(1)) for m in (re.match(r"^HELD update (\d+) ", x) for x in msgs) if m})
    check(f"#7 no cascade of holds (known queue defects {sorted(KNOWN)} held on their own)", set(held) - KNOWN == {X}, f"slots ever held: {held}")

summary = "\n".join(results) + f"\n{sum(r.startswith('PASS') for r in results)}/{len(results)} checks passed ({SC})\n"
open(f"{OUT}/{SC}-summary.txt", "w").write(summary)
print(summary)
sys.exit(0 if all(r.startswith("PASS") for r in results) else 1)
