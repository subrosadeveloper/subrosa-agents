#!/usr/bin/env python3
"""Unit tests for release.py (stdlib only, no network, no real remote): python3 app/scripts/release/test_release.py
The whole-runner proof is the Linux sandbox (sandbox/run-sandbox.sh); these pin the rules that need no repo."""
import importlib.util
import json
import os
import shutil
import subprocess
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("release", os.path.join(HERE, "release.py"))
R = importlib.util.module_from_spec(spec)
spec.loader.exec_module(R)


def fake_sched(n=5, needs=None):
    s = {"slotMinutes": 60, "slots": [{"slot": i, "id": f"U{i:02d}", "needs": (needs or {}).get(i, [])} for i in range(1, n + 1)]}
    R.slot_times(s, "2026-12-01T15:00:00Z")
    return s


class T(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        R.CFG = dict(R.DEFAULTS, STATE_DIR=self.d, SANDBOX="1", REPO=self.d)
        os.environ.pop("SUBROSA_NOW", None)
        os.environ.pop(R.ARM_ENV, None)

    def test_utc_only(self):
        for bad in ("2026-12-01T15:00:00", "2026-12-01T15:00:00+01:00", "2026-12-01 10:00 EST"):
            with self.assertRaises(SystemExit):
                R.parse(bad)
        self.assertEqual(R.iso(R.parse("2026-12-01T15:00:00+00:00")), "2026-12-01T15:00:00Z")

    def test_hourly_slots_cross_days_in_utc(self):
        s = fake_sched(72)
        self.assertEqual(s["slots"][0]["at"], "2026-12-01T15:00:00Z")
        self.assertEqual(s["slots"][9]["at"], "2026-12-02T00:00:00Z")
        self.assertEqual(s["slots"][71]["at"], "2026-12-04T14:00:00Z")

    def test_not_armed_without_flag_and_env(self):
        # the real flag is a fixed root path that exists on the armed box (the public gate runs there), so the guard is
        # proven against a flag path that does not exist; the fixed path itself is checked by test_real_flag_path_fixed
        real = R.REAL_FLAG
        try:
            R.REAL_FLAG = os.path.join(tempfile.mkdtemp(), "ALLOW_REAL_RELEASE")
            with self.assertRaises(R.Refused):
                R.guard()
            os.environ[R.ARM_ENV] = "1"
            with self.assertRaises(R.Refused):
                R.guard()
        finally:
            R.REAL_FLAG = real

    def test_real_flag_path_fixed(self):
        self.assertEqual(R.REAL_FLAG, "/etc/subrosa-release/ALLOW_REAL_RELEASE")

    def test_local_targets(self):
        for ok in ("/srv/x.git", "file:///srv/x.git", "http://127.0.0.1:48810", "http://localhost:48810/x"):
            self.assertTrue(R.is_local(ok), ok)
        for bad in ("https://api.github.com", "git@github.com:a/b.git", "http://127.0.0.1.evil.com", "https://api.telegram.org", ""):
            self.assertFalse(R.is_local(bad), bad)

    def test_fake_clock_only_in_sandbox(self):
        os.environ["SUBROSA_NOW"] = "2030-01-01T00:00:00Z"
        self.assertEqual(R.iso(R.now()), "2030-01-01T00:00:00Z")
        R.CFG["SANDBOX"] = "0"
        self.assertNotEqual(R.iso(R.now())[:4], "2030")
        self.assertFalse(R.inject("gate", 1))

    def test_note_names(self):
        self.assertEqual(R.note_name("U02"), "TU02.md")
        self.assertEqual(R.note_name("C2"), "TUC02.md")
        self.assertEqual(R.note_name("R10"), "TUR10.md")
        self.assertEqual(R.note_name("S5"), "TUS05.md")

    def test_dependants_wait_others_go(self):
        s = fake_sched(4, needs={2: [1]})
        st = {"slots": {str(i): {"status": "pending"} for i in range(1, 5)}}
        st["slots"]["1"]["status"] = "held"
        os.environ["SUBROSA_NOW"] = "2026-12-01T18:30:00Z"
        u, why = R.next_due(st, s)
        self.assertEqual(u["slot"], 3)
        self.assertEqual(st["slots"]["2"]["waitingOn"], [1])
        self.assertIn("slot 2 waits on slot 1 (held)", why)

    def test_catch_up_gap(self):
        s = fake_sched(3)
        st = {"slots": {str(i): {"status": "pending"} for i in range(1, 4)}, "lastReleaseAt": "2026-12-01T17:59:30Z"}
        os.environ["SUBROSA_NOW"] = "2026-12-01T18:00:30Z"
        u, why = R.next_due(st, s)
        self.assertIsNone(u)
        self.assertIn("catch-up gap", why)

    def test_alerts_keyed_by_cause(self):
        os.environ["SUBROSA_NOW"] = "2026-12-01T15:00:00Z"
        st = {}
        R.notify(st, "a", key="public-copy")
        R.notify(st, "b", key="public-copy")
        os.environ["SUBROSA_NOW"] = "2026-12-01T16:00:01Z"
        R.notify(st, "c", key="public-copy")
        self.assertEqual([m["text"] for m in st["outbox"]], ["a", "c"])

    def test_future_alert_stamp_does_not_mute(self):
        # a keyed alert stamped while the clock ran ahead (skew) must not silence that alert once the clock is right
        st = {"alerts": {"fetch": "2026-12-02T15:00:00Z"}}
        os.environ["SUBROSA_NOW"] = "2026-12-01T15:05:00Z"
        R.notify(st, "cannot fetch", key="fetch")
        self.assertEqual([m["text"] for m in st["outbox"]], ["cannot fetch"])
        self.assertEqual(st["alerts"]["fetch"], "2026-12-01T15:05:00Z")

    def test_disk_full_pass_alerts_directly(self):
        # the state cannot be written (disk full): no switch, exit 1, and the alert goes straight to the notifier
        import errno
        sent = []
        for name in ("guard", "schedule", "run"):
            self.addCleanup(setattr, R, name, getattr(R, name))
        R.guard = lambda: None
        R.schedule = lambda: (_ for _ in ()).throw(OSError(errno.ENOSPC, "No space left on device"))
        R.run = lambda cmd, **kw: (sent.append((cmd, kw.get("inp"))), (0, ""))[1]
        os.environ["SUBROSA_NOW"] = "2026-12-01T15:00:00Z"
        self.assertEqual(R.cmd_tick({}), 1)
        self.assertEqual(len(sent), 1)
        self.assertTrue(sent[0][0][-1].endswith("subrosa-release-notify"))
        self.assertIn("No space left", sent[0][1])
        os.environ["SUBROSA_NOW"] = "2026-12-01T15:30:00Z"
        R.cmd_tick({})
        self.assertEqual(len(sent), 1, "one alert per hour, not one per pass")
        os.environ["SUBROSA_NOW"] = "2026-12-01T16:00:01Z"
        R.cmd_tick({})
        self.assertEqual(len(sent), 2)

    def test_stale_git_locks_cleaned_and_named(self):
        # a kill -9 inside git leaves *.lock files that fail every later pass: old ones go (named), fresh ones stay
        import time
        g = os.path.join(self.d, "repo", ".git")
        os.makedirs(os.path.join(g, "worktrees", "gate"))
        os.makedirs(os.path.join(g, "objects"))
        old = [os.path.join(g, "index.lock"), os.path.join(g, "worktrees", "gate", "index.lock")]
        keep = [os.path.join(g, "packed-refs.lock"), os.path.join(g, "objects", "x.lock")]
        for p in old + keep:
            open(p, "w").close()
        for p in old + keep[1:]:
            os.utime(p, (time.time() - 1200, time.time() - 1200))
        R.CFG.update(REPO=os.path.join(self.d, "repo"), PUBLIC_MIRROR=os.path.join(self.d, "none.git"))
        self.addCleanup(setattr, R, "git_running", R.git_running)
        R.git_running = lambda: False
        os.environ["SUBROSA_NOW"] = "2026-12-01T15:00:00Z"
        self.assertEqual(sorted(R.clean_stale_locks()), sorted(old))
        self.assertEqual([os.path.exists(p) for p in old + keep], [False, False, True, True])
        with open(os.path.join(self.d, "log", "release.log")) as f:
            self.assertIn(old[0], f.read())
        open(old[0], "w").close()
        os.utime(old[0], (time.time() - 1200, time.time() - 1200))
        R.git_running = lambda: True  # a git is running: touch nothing
        self.assertEqual(R.clean_stale_locks(), [])
        self.assertTrue(os.path.exists(old[0]))

    def test_git_running_ignores_zombies(self):
        # a finished background git (auto gc) left as a zombie must not block the stale-lock cleanup forever
        proc = os.path.join(self.d, "proc")
        for pid, line in (("11", "11 (git) Z 1 1"), ("12", "12 (python3) S 1 1")):
            os.makedirs(os.path.join(proc, pid))
            with open(os.path.join(proc, pid, "stat"), "w") as f:
                f.write(line + " 0 0\n")
        self.assertFalse(R.git_running(proc))
        os.makedirs(os.path.join(proc, "13"))
        with open(os.path.join(proc, "13", "stat"), "w") as f:
            f.write("13 (git) D 1 1 0 0\n")
        self.assertTrue(R.git_running(proc))

    def write_note(self, uid, body):
        nd = os.path.join(self.d, "notes")
        os.makedirs(nd, exist_ok=True)
        with open(os.path.join(nd, R.note_name(uid)), "w") as f:
            f.write(body)
        R.CFG["NOTES_DIR"] = nd

    def test_note_headings_any_case(self):
        for i, (pub, tg) in enumerate((("## Public notes", "## Telegram"), ("## PUBLIC NOTES", "## TELEGRAM"),
                                       ("## public Notes", "## telegram"))):
            uid = f"U{i + 1:02d}"
            self.write_note(uid, f"# TU{i + 1:02d}. Faster exits (S)\n\nQueue: slot {i + 1}, commit abcdef1\n\n"
                                 f"{pub}\nExits are faster.\n\n{tg}\nShort post.\n\n## Evidence\nlogs\n")
            n = R.read_notes(uid)
            self.assertEqual((n["title"], n["public"], n["telegram"], n["slot"]),
                             ("Faster exits", "Exits are faster.", "Short post.", i + 1), pub)
        self.write_note("U09", "# TU09. X\n\n## Public notes extra\nnot this\n")
        self.assertEqual(R.read_notes("U09")["public"], "")

    def changelog_case(self):
        self.write_note("U01", "# TU01. One (S)\n\n## PUBLIC NOTES\nPlain one.\n")
        self.write_note("U02", "# TU02. Two (S)\n\n## Public notes\nPlain two.\n")
        s = {"slots": [{"slot": 1, "id": "U01", "title": "One", "needs": []},
                       {"slot": 2, "id": "U02", "title": "Two", "needs": []}]}
        return s

    def test_changelog_entry_once_and_idempotent(self):
        s = self.changelog_case()
        t = {"status": "released", "landedSha": "a" * 40, "releasedAt": "2026-12-01T15:01:00Z", "public": "pending"}
        self.assertTrue(R.changelog_add(s["slots"][0], t))
        self.assertFalse(R.changelog_add(s["slots"][0], t))  # a retried public copy writes nothing new
        t2 = dict(t, landedSha="b" * 40)
        self.assertFalse(R.changelog_add(s["slots"][0], t2))  # keyed by slot, the first landed sha stays
        log = R.load("changelog.json", [])
        self.assertEqual(log, [{"slot": 1, "id": "U01", "title": "One", "private": "a" * 40, "date": "2026-12-01",
                                "notes": "Plain one."}])

    def test_changelog_nothing_for_held_or_failed(self):
        s = self.changelog_case()
        for st in ("held", "pending", "in_progress", "rolled_back", "rollback_failed"):
            self.assertFalse(R.changelog_add(s["slots"][1], {"status": st, "landedSha": "c" * 40}), st)
        self.assertFalse(R.changelog_add(s["slots"][1], {"status": "released"}))
        self.assertEqual(R.load("changelog.json", []), [])

    def test_release_title_equals_changelog_heading(self):
        # sync-public renders "## Update N: <title>" from the entry; release_tick titles the Release the same way
        s = self.changelog_case()
        R.changelog_add(s["slots"][1], {"status": "released", "landedSha": "d" * 40, "releasedAt": "2026-12-01T16:00:00Z"})
        e = R.load("changelog.json", [])[0]
        self.assertEqual(f"Update {e['slot']}: {e['title']}", f"Update {s['slots'][1]['slot']}: {s['slots'][1]['title']}")
        import inspect
        self.assertIn('"title": f"Update {u[\'slot\']}: {u[\'title\']}"', inspect.getsource(R.release_tick))

    def test_post_check_busy_75_retries_without_rollback(self):
        # Hardening #4: POST_CHECK runs subrosa-deploy; its exit 75 (another deploy holds the lock) is retry-later
        sha = "b" * 40
        u = {"slot": 1, "id": "U01", "title": "t"}
        st = {"slots": {"1": {"status": "in_progress", "done": ["apply", "gate", "push"], "landedSha": sha, "attempts": 1, "gate": ["app:bun test:all"]}}}
        s = {"slots": [u]}
        rolled, sent = [], []
        saved = (R.remote_main, R.rollback, R.notify, R.read_notes)
        R.remote_main = lambda: sha
        R.read_notes = lambda uid, notes_dir=None: {"telegram": "n", "public": "n"}
        R.rollback = lambda st, u, t, reason: rolled.append(reason)
        R.notify = lambda st, text, key=None, every=3600: sent.append(text)
        try:
            R.CFG["POST_CHECK"] = "echo another deploy holds the lock; exit 75"
            for _ in range(int(R.CFG["TRANSIENT_ALERT_AFTER"])):
                self.assertFalse(R.release_one(st, s, u))
            t = st["slots"]["1"]
            self.assertEqual(t["status"], "in_progress")
            self.assertEqual(t["done"], ["apply", "gate", "push"])
            self.assertEqual(t["transient"], int(R.CFG["TRANSIENT_ALERT_AFTER"]))
            self.assertEqual(rolled, [])
            self.assertEqual(len(sent), 1)  # one alert at the cap, still retrying
            self.assertIn("busy", sent[0])
            R.CFG["POST_CHECK"] = "exit 0"
            self.assertTrue(R.release_one(st, s, u))
            self.assertEqual(st["slots"]["1"]["status"], "released")
            # any other failure still rolls back
            st["slots"]["1"].update(status="in_progress", done=["apply", "gate", "push"])
            R.CFG["POST_CHECK"] = "exit 3"
            self.assertFalse(R.release_one(st, s, u))
            self.assertEqual(len(rolled), 1)
            self.assertIn("exit 3", rolled[0])
        finally:
            R.remote_main, R.rollback, R.notify, R.read_notes = saved

    def test_gate_install_is_frozen_and_runs_no_scripts(self):
        # DR3-5: drive gate() up to its installs with git and the process runner stubbed; record every command
        g = os.path.join(self.d, "gate")
        for p in R.PKGS:
            os.makedirs(os.path.join(g, p))
            with open(os.path.join(g, p, "package.json"), "w") as f:
                f.write("{}")
        os.makedirs(os.path.join(g, ".git"))
        bun = os.path.join(self.d, "bun")
        with open(bun, "w") as f:
            f.write("#!/bin/sh\n")
        os.chmod(bun, 0o755)
        R.CFG.update(GATE_DIR=g, BUN=bun)
        calls = []

        class Stop(Exception):
            pass

        def fake_run(cmd, cwd=None, env=None, inp=None, timeout=1800):
            calls.append(list(cmd))
            if len(calls) == len(R.PKGS):
                raise Stop()
            return 0, ""

        saved = (R.run, R.git, R.lock_hash)
        R.run, R.git, R.lock_hash = fake_run, (lambda *a, **k: ""), (lambda g, p: "h-" + p)
        try:
            with self.assertRaises(Stop):
                R.gate({"slot": 1}, {"landedSha": "a" * 40})
        finally:
            R.run, R.git, R.lock_hash = saved
        self.assertEqual(len(calls), len(R.PKGS))
        for c in calls:
            self.assertEqual(c[0], bun)
            self.assertEqual(c[1], "install")
            self.assertIn("--frozen-lockfile", c)
            self.assertIn("--ignore-scripts", c)


class TeamPosts(unittest.TestCase):
    """crypto-telegram-ops and crypto-launch-day: every pause, resume and time move is posted in plain words with each
    time in UTC, the team's zone and the owner's (DST checked); a retry that heals itself is log only; an unarmed runner
    prints drafts and posts nothing."""

    def setUp(self):
        self.d = tempfile.mkdtemp()
        R.CFG = dict(R.DEFAULTS, STATE_DIR=self.d, SANDBOX="1", REPO=self.d)
        os.environ["SUBROSA_NOW"] = "2026-12-01T14:00:00Z"
        self.flag = os.path.join(self.d, "ALLOW_REAL_RELEASE")
        open(self.flag, "w").close()
        self.saved = (R.REAL_FLAG, R.run)
        R.REAL_FLAG = self.flag
        self.sent = []

        def fake_run(cmd, cwd=None, env=None, inp=None, timeout=1800):
            if cmd and str(cmd[-1]).endswith("subrosa-release-notify"):
                self.sent.append(inp)
            return 0, ""
        R.run = fake_run
        s = fake_sched(3)
        for u in s["slots"]:
            u["title"] = f"Title {u['slot']}"
        R.save("schedule.json", s)
        R.save("state.json", {"slots": {str(i): {"status": "pending", "attempts": 0, "done": []} for i in (1, 2, 3)}})

    def tearDown(self):
        R.REAL_FLAG, R.run = self.saved
        os.environ.pop("SUBROSA_NOW", None)
        shutil.rmtree(self.d, ignore_errors=True)

    def test_times_in_three_zones_with_dst(self):
        self.assertEqual(R.zones("2026-12-01T15:00:00Z"), "15:00 UTC Tue Dec 1 (18:00 MSK, 10:00 AM EST Tue Dec 1)")
        # US clocks go back on the first Sunday of November (2026-11-01 06:00 UTC); Moscow has no DST
        self.assertEqual(R.zones("2026-11-01T05:30:00Z"), "05:30 UTC Sun Nov 1 (08:30 MSK, 1:30 AM EDT Sun Nov 1)")
        self.assertEqual(R.zones("2026-11-01T06:30:00Z"), "06:30 UTC Sun Nov 1 (09:30 MSK, 1:30 AM EST Sun Nov 1)")
        R.CFG["OWNER_TZ"] = "Asia/Dubai"
        self.assertIn("7:00 PM +04 Tue Dec 1", R.zones("2026-12-01T15:00:00Z"))

    def test_planned_pause_is_announced_once_and_never_nags(self):
        R.cmd_pause({"reason": "the token address"})
        self.assertEqual(self.sent, ["Short planned pause to ship the token address. Nothing is broken and nobody is "
                                     "affected. Next: Update 1 stays at 15:00 UTC Tue Dec 1 (18:00 MSK, 10:00 AM EST Tue Dec 1)."])
        self.assertTrue(open(R.path("PAUSE")).read().startswith(R.HAND_PAUSE))
        R.cmd_pause({"reason": "again"})  # already paused: nothing changes, nothing posted
        R.tick_pass()  # the pass sees the announced hand pause: log only
        self.assertEqual(len(self.sent), 1)

    def test_a_pause_nobody_announced_alerts_in_plain_words(self):
        with open(R.path("PAUSE"), "w") as f:
            f.write("2026-12-01T13:00:00Z paused by the runner: rollback of slot 2 U02 incomplete\n")
        R.tick_pass()
        self.assertEqual(len(self.sent), 1)
        self.assertTrue(self.sent[0].startswith("Releases are PAUSED: "))
        self.assertIn("Who acts: the owner", self.sent[0])

    def test_resume_posts_the_next_update_time(self):
        R.cmd_pause({"reason": ""})
        self.assertTrue(self.sent[0].startswith("Short planned pause. Nothing is broken"))
        R.cmd_resume({"slot": None})
        self.assertEqual(self.sent[1], "Resumed. Next: Update 1 at 15:00 UTC Tue Dec 1 (18:00 MSK, 10:00 AM EST Tue Dec 1).")
        os.environ["SUBROSA_NOW"] = "2026-12-01T15:30:00Z"
        R.cmd_hold({"slot": "1", "reason": "x"})
        R.cmd_resume({"slot": "1"})
        self.assertIn("held by hand", self.sent[2])
        self.assertIn("Users: not affected", self.sent[2])
        self.assertTrue(self.sent[3].startswith("Update 1 is back in line after a hold. Next: Update 1 on the next pass "
                                                "(it was due at 15:00 UTC Tue Dec 1"), self.sent[3])

    def test_moving_the_launch_is_posted_in_three_zones(self):
        R.cmd_set_times({"--launch-at": "2026-12-02T16:00:00Z"})
        self.assertEqual(self.sent, ["Launch moved to 16:00 UTC Wed Dec 2 (19:00 MSK, 11:00 AM EST Wed Dec 2). Every update "
                                     "moves with it: Update 1 at 16:00 UTC Wed Dec 2 (19:00 MSK, 11:00 AM EST Wed Dec 2), "
                                     "the last (Update 3) at 18:00 UTC Wed Dec 2 (21:00 MSK, 1:00 PM EST Wed Dec 2)."])

    def test_unarmed_owner_commands_print_a_draft_and_post_nothing(self):
        os.remove(self.flag)
        R.cmd_set_times({"--launch-at": "2026-12-02T16:00:00Z"})
        R.cmd_pause({"reason": "a fix"})
        self.assertEqual(self.sent, [])
        self.assertEqual(R.load("state.json", {}).get("outbox", []), [])

    def test_gate_retry_is_log_only_and_the_hold_says_who_acts(self):
        st = R.load("state.json", {})
        u = R.schedule()["slots"][0]
        t = st["slots"]["1"]
        t["attempts"] = 1
        R.before_switch_failed(st, u, t, R.Fail("bun test red"))
        self.assertEqual(st.get("outbox", []), [], "a retry that may heal itself is log only")
        t["attempts"] = int(R.CFG["GATE_RETRIES"])
        R.before_switch_failed(st, u, t, R.Fail("bun test red"))
        self.assertEqual(len(st["outbox"]), 1)
        msg = st["outbox"][0]["text"]
        self.assertTrue(msg.startswith("HELD update 1 "))
        self.assertIn("Users: not affected", msg)
        self.assertIn("Who acts: the owner", msg)

    def test_schedule_post_from_the_queue_in_chunks(self):
        s = fake_sched(72)
        for u in s["slots"]:
            u["title"] = "A plain title of a normal length for one tech update"
        st = {"slots": {str(i): {"status": "released" if i <= 2 else "pending"} for i in range(1, 73)}}
        chunks = R.schedule_post(s, st)
        self.assertGreater(len(chunks), 1)
        self.assertTrue(all(len(c) < 3800 for c in chunks), [len(c) for c in chunks])
        text = "\n".join(chunks)
        self.assertNotIn("Update 1,", text)
        self.assertNotIn("Update 2,", text)
        self.assertIn("17:00 UTC Tue Dec 1 (20:00 MSK, 12:00 PM EST Tue Dec 1): Update 3, A plain title", text)
        self.assertIn("Wed Dec 2 (UTC day)", text)
        self.assertTrue(chunks[-1].endswith("one that fails is held, never released broken."))
        self.assertNotIn("\u2014", text)
        R.cmd_schedule_post({"post": False})
        self.assertEqual(self.sent, [])
        self.assertTrue(os.path.exists(R.path("schedule-post.txt")))


class Frontend(unittest.TestCase):
    """crypto-tech-updates "Before arming": frontend live = the Vercel production deployment of the landed sha is READY.
    A fake subrosa-release-vercel wrapper answers from a script of states (one per call; NOTOKEN = exit 3)."""

    def setUp(self):
        self.d = tempfile.mkdtemp()
        repo = os.path.join(self.d, "repo")
        os.makedirs(os.path.join(repo, "site"))
        g = lambda *a: subprocess.run(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@t.invalid",
                                       "-c", "commit.gpgsign=false", *a], check=True, capture_output=True, text=True).stdout.strip()
        g("init", "-q")
        open(os.path.join(repo, "README.md"), "w").write("x\n")
        g("add", "-A"); g("commit", "-qm", "base")
        open(os.path.join(repo, "site", "page.tsx"), "w").write("new\n")
        g("add", "-A"); g("commit", "-qm", "site change")
        self.site_sha = g("rev-parse", "HEAD")
        open(os.path.join(repo, "README.md"), "w").write("y\n")
        g("add", "-A"); g("commit", "-qm", "docs change")
        self.other_sha = g("rev-parse", "HEAD")
        sbin = os.path.join(self.d, "sbin")
        os.makedirs(sbin)
        self.answers, self.calls = os.path.join(self.d, "answers"), os.path.join(self.d, "calls")
        w = os.path.join(sbin, "subrosa-release-vercel")
        with open(w, "w") as f:
            f.write('#!/bin/sh\necho "$1" >> "%s"\n'
                    'a=$(head -n 1 "%s"); [ "$(wc -l < "%s")" -gt 1 ] && sed -i.bak 1d "%s"\n'
                    '[ "$a" = NOTOKEN ] && { echo "no Vercel token saved" >&2; exit 3; }\n'
                    'echo "$a"\n' % (self.calls, self.answers, self.answers, self.answers))
        os.chmod(w, 0o755)
        R.CFG = dict(R.DEFAULTS, STATE_DIR=self.d, SANDBOX="1", REPO=repo, SBIN=sbin, SUDO="",
                     FRONTEND_WAIT_SECONDS="5", FRONTEND_POLL_SECONDS="0", POST_CHECK="echo x >> %s/postcheck" % self.d)
        os.environ.pop("SUBROSA_NOW", None)
        self.rolled, self.sent = [], []
        self.saved = (R.remote_main, R.rollback, R.notify, R.read_notes, getattr(R, "site_fingerprint", None))
        R.read_notes = lambda uid, notes_dir=None: {"telegram": "n", "public": "n"}
        R.rollback = lambda st, u, t, reason: (self.rolled.append(reason), t.update(status="rolled_back"))
        R.notify = lambda st, text, key=None, every=3600: self.sent.append(text)

    def tearDown(self):
        R.remote_main, R.rollback, R.notify, R.read_notes, R.site_fingerprint = self.saved
        os.environ.pop("SUBROSA_NOW", None)

    def pass_(self, sha, answers, st=None):
        with open(self.answers, "w") as f:
            f.write("\n".join(answers) + "\n")
        R.remote_main = lambda: sha
        u = {"slot": 1, "id": "U01", "title": "t"}
        st = st or {"slots": {"1": {"status": "in_progress", "done": ["apply", "gate", "push"], "landedSha": sha,
                                    "attempts": 1, "gate": ["site"]}}}
        return R.release_one(st, {"slots": [u]}, u), st, st["slots"]["1"]

    def ncalls(self, name="calls"):
        p = os.path.join(self.d, name)
        return len(open(p).read().split()) if os.path.exists(p) else 0

    def test_ready_releases(self):
        ok, st, t = self.pass_(self.site_sha, ["READY"])
        self.assertTrue(ok)
        self.assertEqual(t["status"], "released")
        self.assertTrue(t["frontend"].startswith("Vercel READY"), t["frontend"])
        self.assertEqual(open(self.calls).read().split(), [self.site_sha])  # asked about exactly the landed sha
        self.assertEqual(self.rolled, [])

    def test_building_then_ready_in_one_pass(self):
        ok, st, t = self.pass_(self.site_sha, ["none", "BUILDING", "BUILDING", "READY"])
        self.assertTrue(ok)
        self.assertEqual(self.ncalls(), 4)
        self.assertEqual(t["status"], "released")

    def test_building_past_the_pass_retries_only_this_step(self):
        R.CFG["FRONTEND_WAIT_SECONDS"] = "0"
        ok, st, t = self.pass_(self.site_sha, ["BUILDING"])
        self.assertFalse(ok)
        self.assertEqual(t["status"], "in_progress")
        self.assertIn("check", t["done"])
        self.assertIn("not READY yet", t["lastError"])
        self.assertEqual(self.rolled, [])
        ok, st, t = self.pass_(self.site_sha, ["READY"], st)
        self.assertTrue(ok)
        self.assertEqual(t["status"], "released")
        self.assertEqual(self.ncalls("postcheck"), 1)  # the deploy step is not run again for the frontend wait
        self.assertNotIn("frontendSince", t)

    def test_error_rolls_back_once(self):
        ok, st, t = self.pass_(self.site_sha, ["BUILDING", "ERROR"])
        self.assertFalse(ok)
        self.assertEqual(len(self.rolled), 1)
        self.assertIn("ERROR", self.rolled[0])
        self.assertNotEqual(t["status"], "released")
        self.assertEqual(self.ncalls(), 2)  # no polling after ERROR, no wait on the revert (no rollback loop)

    def test_not_ready_by_the_deadline_rolls_back(self):
        os.environ["SUBROSA_NOW"] = "2026-12-01T16:00:00Z"
        st = {"slots": {"1": {"status": "in_progress", "done": ["apply", "gate", "push", "check"], "landedSha": self.site_sha,
                              "attempts": 1, "gate": ["site"], "frontendSince": "2026-12-01T15:00:00Z"}}}
        ok, st, t = self.pass_(self.site_sha, ["BUILDING"], st)
        self.assertFalse(ok)
        self.assertEqual(len(self.rolled), 1)
        self.assertIn("not READY 30 min", self.rolled[0])

    def test_no_site_change_never_asks_vercel(self):
        ok, st, t = self.pass_(self.other_sha, ["ERROR"])
        self.assertTrue(ok)
        self.assertEqual(t["frontend"], "no site change")
        self.assertEqual(self.ncalls(), 0)

    def test_no_token_falls_back_to_the_site_fingerprint(self):
        R.CFG["SITE_URL"] = "http://127.0.0.1:9/"
        fps = iter(["fp-new", "fp-new"])
        R.site_fingerprint = lambda: next(fps)
        st = {"slots": {"1": {"status": "in_progress", "done": ["apply", "gate", "push"], "landedSha": self.site_sha,
                              "attempts": 1, "gate": ["site"], "sitePre": "fp-old"}}}
        ok, st, t = self.pass_(self.site_sha, ["NOTOKEN"], st)
        self.assertTrue(ok)
        self.assertIn("fingerprint changed", t["frontend"])
        self.assertEqual(self.rolled, [])

    def test_no_token_and_no_site_url_is_unchecked_not_blocked(self):
        ok, st, t = self.pass_(self.site_sha, ["NOTOKEN"])
        self.assertTrue(ok)
        self.assertIn("unchecked", t["frontend"])


class Announce(unittest.TestCase):
    """Launch-visible gate: after each GitHub Release, the poster goes to the team Telegram group through the root
    announcer wrapper (square poster + Release link, then the wide X poster), in slot order, once per slot."""

    def setUp(self):
        self.d = tempfile.mkdtemp()
        sbin = os.path.join(self.d, "sbin")
        os.makedirs(sbin)
        self.calls, self.fail = os.path.join(self.d, "calls"), os.path.join(self.d, "fail")
        w = os.path.join(sbin, "subrosa-release-announce")
        with open(w, "w") as f:
            f.write('#!/bin/sh\ncat >> "%s"; echo >> "%s"\n[ -e "%s" ] && { echo "telegram said: no" >&2; exit 1; }\necho announced\n'
                    % (self.calls, self.calls, self.fail))
        os.chmod(w, 0o755)
        R.CFG = dict(R.DEFAULTS, STATE_DIR=self.d, SANDBOX="1", SBIN=sbin, SUDO="")
        self.sent = []
        self.saved = (R.notify,)
        R.notify = lambda st, text, key=None, every=3600: self.sent.append((key, text))
        self.s = {"slots": [{"slot": 1, "id": "U01", "title": "one"}, {"slot": 2, "id": "U02", "title": "two"},
                            {"slot": 3, "id": "U03", "title": "three"}]}

    def tearDown(self):
        (R.notify,) = self.saved
        shutil.rmtree(self.d, ignore_errors=True)

    def reqs(self):
        if not os.path.exists(self.calls):
            return []
        return [json.loads(l) for l in open(self.calls).read().splitlines() if l.strip()]

    def test_announces_each_released_slot_once_in_order(self):
        st = {"slots": {"1": {"release": "done", "releaseUrl": "https://x/rel/1"},
                        "2": {"release": "done", "releaseUrl": "https://x/rel/2"},
                        "3": {"release": "pending"}}}
        R.announce_tick(st, self.s)
        r = self.reqs()
        self.assertEqual([x["tag"] for x in r], ["update-01", "update-02"])
        self.assertIn("Update 1 of 3: one", r[0]["caption"])
        self.assertIn("https://x/rel/1", r[0]["caption"])
        self.assertIn("https://x/rel/1", r[0]["wide_caption"])
        self.assertEqual(st["slots"]["1"]["announce"], "done")
        self.assertNotIn("announce", st["slots"]["3"])
        R.announce_tick(st, self.s)
        self.assertEqual(len(self.reqs()), 2)  # never twice

    def test_failure_alerts_once_keeps_order_and_retries(self):
        open(self.fail, "w").close()
        st = {"slots": {"1": {"release": "done", "releaseUrl": "u1"}, "2": {"release": "done", "releaseUrl": "u2"},
                        "3": {"release": "pending"}}}
        R.announce_tick(st, self.s)
        self.assertEqual([x["tag"] for x in self.reqs()], ["update-01"])  # stops at the first failure
        self.assertNotEqual(st["slots"]["1"].get("announce"), "done")
        self.assertEqual(self.sent[0][0], "tg-announce")
        self.assertIn("the update itself is out", self.sent[0][1])
        os.remove(self.fail)
        R.announce_tick(st, self.s)
        self.assertEqual(st["slots"]["1"]["announce"], "done")
        self.assertEqual(st["slots"]["2"]["announce"], "done")

    def test_numbered_poster_fallback_is_logged_never_alerted(self):
        w = os.path.join(R.CFG["SBIN"], "subrosa-release-announce")
        with open(w, "w") as f:
            f.write('#!/bin/sh\ncat > /dev/null\necho "poster set: numbered (no Telegram poster staged)"\necho announced\n')
        st = {"slots": {"1": {"release": "done", "releaseUrl": "u1"}, "2": {"release": "pending"}, "3": {}}}
        R.announce_tick(st, self.s)
        self.assertEqual(st["slots"]["1"]["announce"], "done")
        self.assertEqual(self.sent, [])  # log only: the post went out
        log = open(os.path.join(self.d, "log", "release.log")).read()
        self.assertIn("update-01 used the numbered set", log)

    def test_tick_pass_runs_the_announcer_after_releases(self):
        src = open(R.__file__).read()
        self.assertIn("(public_tick, release_tick, announce_tick, enclave_tick)", src)


class EnclaveBatch(unittest.TestCase):
    """D86: at most one enclave batch per 6 h window from the launch, only when the public tip changed an image input;
    build, pin, upgrade and check; any failure holds until the next window with ENCLAVE BATCH HELD."""
    OLD, NEW = "sha256:" + "a" * 64, "sha256:" + "b" * 64

    def g(self, *a):
        subprocess.run(["git", "-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@example.invalid", *a],
                       cwd=self.pub, check=True, capture_output=True)
        return subprocess.run(["git", "rev-parse", "HEAD"], cwd=self.pub, capture_output=True, text=True).stdout.strip()

    def commit(self, rel, text):
        p = os.path.join(self.pub, rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w") as f:
            f.write(text)
        self.g("add", "-A")
        return self.g("commit", "-q", "-m", f"change {rel}")

    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.pub = os.path.join(self.d, "pub")
        os.makedirs(self.pub)
        self.g("init", "-q", "-b", "main")
        self.commit("app/compose.yaml", f"services:\n  enclave:\n    image: subrosa-enclave@{self.OLD}\n  reporter:\n    image: subrosa-enclave@{self.OLD}\n")
        self.base = self.commit("app/src/enclave/x.ts", "export const x = 1\n")
        R.CFG = dict(R.DEFAULTS, STATE_DIR=os.path.join(self.d, "state"), SANDBOX="1", REPO=self.d, PUBLIC_MIRROR=self.pub,
                     ENCLAVE_DIR=os.path.join(self.d, "enclave"), ENCLAVE_BASE_PUBLIC=self.base, PHALA_DEPLOY="/fake/phala-deploy.sh")
        os.makedirs(R.CFG["STATE_DIR"])
        self.s = fake_sched(12)
        self.st = {"slots": {str(i): {"status": "released", "public": "done"} for i in range(1, 13)}}
        self.calls, self.run_state, self.up_codes = [], "completed", []
        self.conclusion, self.health_hash = "success", "c" * 64
        orig = R.run

        def fake(cmd, cwd=None, env=None, inp=None, timeout=1800):
            if cmd[0] == "git":
                return orig(cmd, cwd=cwd, env=env, inp=inp, timeout=timeout)
            if cmd[-1].endswith("subrosa-release-enclave"):
                q = json.loads(inp)
                self.calls.append(q["action"])
                if q["action"] == "dispatch":
                    return 0, "dispatched\n"
                if q["action"] == "run":
                    return 0, json.dumps({"id": 77, "status": self.run_state, "conclusion": self.conclusion}) + "\n"
                return 0, self.NEW + "\n"
            if cmd[:1] == ["/bin/bash"] and cmd[-1] == "--upgrade":
                self.assertEqual(cmd[1], "/fake/phala-deploy.sh")
                self.calls.append("upgrade:" + os.path.basename(env["SUBROSA_PHALA_COMPOSE"]))
                self.composes = getattr(self, "composes", []) + [open(env["SUBROSA_PHALA_COMPOSE"]).read()]
                code = self.up_codes.pop(0) if self.up_codes else 0
                d = R.DIGEST_RE.search(self.composes[-1]).group(1)
                return code, (f"UPGRADED composeHash={self.health_hash} digest={d}\n" if code == 0 else "STOP: health mismatch\n")
            raise AssertionError(f"unexpected command {cmd}")
        self.addCleanup(setattr, R, "run", R.run)
        R.run = fake

    def tearDown(self):
        os.environ.pop("SUBROSA_NOW", None)
        shutil.rmtree(self.d, ignore_errors=True)

    def tick(self, at):
        os.environ["SUBROSA_NOW"] = at
        R.enclave_tick(self.st, self.s)
        return self.st.get("enclave", {})

    def outbox(self):
        return "\n".join(m["text"] for m in self.st.get("outbox", []))

    def test_no_batch_inside_the_window(self):
        self.commit("app/src/enclave/x.ts", "export const x = 2\n")
        self.tick("2026-12-01T20:59:00Z")  # launch 15:00, first batch window opens 21:00
        self.assertEqual(self.calls, [])
        e = self.tick("2026-12-01T21:00:00Z")
        self.assertEqual(self.calls, ["dispatch"])
        e.pop("batch")  # drop the in-flight build: the window itself must still refuse a second start
        self.calls.clear()
        self.tick("2026-12-02T02:59:00Z")  # same window: never a second attempt
        self.assertEqual(self.calls, [])

    def test_batch_when_due_and_inputs_changed_records_digest_and_hash(self):
        tip = self.commit("sdk/src/policy.ts", "export const p = 1\n")
        e = self.tick("2026-12-01T21:00:00Z")
        self.assertEqual((self.calls, e["batch"]["phase"], e["batch"]["publicSha"]), (["dispatch"], "build", tip))
        self.run_state = "in_progress"
        self.tick("2026-12-01T21:05:00Z")
        self.assertEqual(self.calls, ["dispatch", "run"])
        self.run_state = "completed"
        e = self.tick("2026-12-01T21:15:00Z")
        self.assertEqual(self.calls, ["dispatch", "run", "run", "digest", "upgrade:compose.next.yaml"])
        self.assertNotIn("batch", e)
        self.assertEqual((e["builtPublic"], e["digest"], e["composeHash"]), (tip, self.NEW, "c" * 64))
        self.assertEqual(e["lastBatch"]["runId"], 77)
        live = os.path.join(self.d, "enclave", "compose.yaml")
        self.assertEqual(open(live).read().count(self.NEW), 2, "every enclave image is pinned to the new digest")
        self.assertNotIn(self.OLD, open(live).read())
        self.assertEqual(os.stat(live).st_mode & 0o777, 0o644)
        self.assertIn("DONE window 1", open(os.path.join(self.d, "state", "log", "enclave-batch.log")).read())
        self.assertIn("Enclave batch done", self.outbox())
        self.calls.clear()
        self.tick("2026-12-02T02:00:00Z")
        self.assertEqual(self.calls, [], "one batch per window")
        self.tick("2026-12-02T03:00:00Z")  # next window, nothing new since the good batch
        self.assertEqual(self.calls, [])
        self.assertIn("lastSkip", self.st["enclave"])

    def test_skip_when_no_image_input_changed(self):
        self.commit("web/src/page.tsx", "x\n")
        self.commit("app/scripts/release/README.md", "x\n")
        self.commit("app/compose.yaml.bak", "x\n")
        e = self.tick("2026-12-01T21:00:00Z")
        self.assertEqual(self.calls, [])
        self.assertEqual(e["window"], 1)
        self.assertIn("skipped, no image input changed", open(os.path.join(self.d, "state", "log", "enclave-batch.log")).read())
        self.assertEqual(self.outbox(), "")

    def test_failure_holds_until_the_next_window_and_alerts(self):
        self.commit("app/bun.lock", "lock 2\n")
        self.tick("2026-12-01T21:00:00Z")
        self.conclusion = "failure"
        e = self.tick("2026-12-01T21:10:00Z")
        self.assertIn("ENCLAVE BATCH HELD", self.outbox())
        self.assertIn("keeps running", self.outbox())
        self.assertIn("next window at 03:00 UTC Wed Dec 2 (06:00 MSK, 10:00 PM EST Tue Dec 1)", self.outbox())
        self.assertEqual(e["held"]["window"], 1)
        self.assertNotIn("builtPublic", e)
        self.calls.clear()
        self.tick("2026-12-01T23:00:00Z")
        self.assertEqual(self.calls, [], "no second attempt inside the held window")
        self.conclusion = "success"
        e = self.tick("2026-12-02T03:00:00Z")
        self.assertEqual(self.calls, ["dispatch"], "the next window tries the same changes again")

    def test_build_deadline_and_a_missing_run_hold(self):
        self.commit("app/tsconfig.json", "{}\n")
        self.tick("2026-12-01T21:00:00Z")
        self.run_state = "queued"
        self.tick("2026-12-01T21:30:00Z")
        self.assertNotIn("held", self.st["enclave"])
        self.tick("2026-12-01T22:01:00Z")
        self.assertIn("did not finish in 60 min", self.st["enclave"]["held"]["reason"])

    def test_sent_and_failed_puts_the_previous_compose_back(self):
        self.commit("app/package.json", "{}\n")
        self.tick("2026-12-01T21:00:00Z")
        self.up_codes = [3, 0]
        e = self.tick("2026-12-01T21:10:00Z")
        self.assertEqual(self.calls[-2:], ["upgrade:compose.next.yaml", "upgrade:compose.yaml"])
        self.assertIn(self.OLD, self.composes[-1], "the rollback sends the previous pin")
        self.assertIn("previous image is back", e["held"]["reason"])
        self.assertIn("ENCLAVE BATCH HELD", self.outbox())
        self.assertFalse(os.path.exists(os.path.join(self.d, "enclave", "compose.next.yaml")))
        self.assertIn(self.OLD, open(os.path.join(self.d, "enclave", "compose.yaml")).read())

    def test_stopped_before_sending_holds_without_rollback(self):
        self.commit("app/src/enclave/x.ts", "export const x = 3\n")
        self.tick("2026-12-01T21:00:00Z")
        self.up_codes = [1]
        e = self.tick("2026-12-01T21:10:00Z")
        self.assertEqual([c for c in self.calls if c.startswith("upgrade")], ["upgrade:compose.next.yaml"])
        self.assertIn("before anything was sent", e["held"]["reason"])

    def test_waits_for_due_updates_to_be_public(self):
        self.commit("app/src/enclave/x.ts", "export const x = 4\n")
        self.st["slots"]["7"]["public"] = "pending"  # slot 7 is at 21:00, the window's opening
        self.tick("2026-12-01T21:05:00Z")
        self.assertEqual(self.calls, [])
        self.tick("2026-12-01T22:00:00Z")  # waited the full hour: build what is public
        self.assertEqual(self.calls, ["dispatch"])

    def test_baseline_is_the_public_copy_of_the_schedule_base(self):
        # runner-bringup#5: the public-sync map (private -> public) names the public sha the launch CVM was built from
        R.CFG["ENCLAVE_BASE_PUBLIC"] = ""
        smap = os.path.join(self.d, "sync-state.json")
        with open(smap + ".map.jsonl", "w") as f:
            f.write(json.dumps({"private": "1" * 40, "public": "2" * 40}) + "\n")
            f.write(json.dumps({"private": "3" * 40, "public": self.base}) + "\n")
        R.CFG["SYNC_ENV"] = os.path.join(self.d, "sync.env")
        with open(R.CFG["SYNC_ENV"], "w") as f:
            f.write(f"SYNC_STATE={smap}\n")
        self.s["base"] = "3" * 40
        self.assertEqual(R.base_public(self.s), self.base)
        self.s["base"] = "4" * 40  # not in the map: no baseline, the batch holds instead of guessing
        self.assertIsNone(R.base_public(self.s))
        self.commit("app/src/enclave/x.ts", "export const x = 6\n")
        e = self.tick("2026-12-01T21:00:00Z")
        self.assertIn("no baseline", e["held"]["reason"])
        self.assertEqual(self.calls, [])

    def test_off_switch(self):
        R.CFG["ENCLAVE_BATCH"] = "0"
        self.commit("app/src/enclave/x.ts", "export const x = 5\n")
        self.tick("2026-12-01T21:00:00Z")
        self.assertEqual(self.calls, [])

    def test_release_note_line_from_the_schedule(self):
        s = fake_sched(12)
        for u in s["slots"]:
            u["files"] = ["web/src/x.ts"]
        for i in (1, 6, 7, 8):
            s["slots"][i - 1]["files"] = ["app/src/enclave/server.ts", "web/src/x.ts"]
        s["slots"][11]["files"] = ["sdk/src/policy.ts"]
        line = "The enclave part of this update goes live in the next enclave batch at %s UTC."
        self.assertEqual(R.enclave_line(s, s["slots"][0]), line % "21:00")   # 15:00
        self.assertEqual(R.enclave_line(s, s["slots"][5]), line % "21:00")   # 20:00
        self.assertEqual(R.enclave_line(s, s["slots"][6]), line % "21:00")   # 21:00 (the batch waits for it)
        self.assertEqual(R.enclave_line(s, s["slots"][7]), line % "03:00")   # 22:00
        self.assertEqual(R.enclave_line(s, s["slots"][11]), line % "03:00")  # 02:00, sdk/src
        self.assertEqual(R.enclave_line(s, s["slots"][1]), "")               # web only
        self.assertEqual(R.with_enclave_line(s, s["slots"][0], "Notes."), "Notes.\n\n" + line % "21:00")
        self.assertEqual(R.with_enclave_line(s, s["slots"][1], "Notes."), "Notes.")
        self.assertFalse(R.touches_image(["app/scripts/x.sh", "app/test/x.ts", "app/compose.yaml", "sdk/test/x.ts"]))
        self.assertTrue(R.touches_image(["app/bun.lock"]))
        R.CFG["ENCLAVE_BATCH"] = "0"
        self.assertEqual(R.enclave_line(s, s["slots"][0]), "")

    def test_release_body_changelog_and_telegram_carry_the_line(self):
        src = open(R.__file__).read()
        self.assertIn('"body": with_enclave_line(s, u, n["public"])', src)
        self.assertIn('"notes": with_enclave_line(s, u, n["public"])', src)
        self.assertIn("with_enclave_line(s, u, n['telegram'] or n['public'])", src)
        self.assertIn('"posters": [f"{tag(u)}.png", f"{tag(u)}-wide.png"]', src, "posters untouched")


FAKE_SYNC = r'''import json, os, subprocess, sys
def g(*a, cwd=None):
    return subprocess.run(["git", *a], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()
priv = g("rev-parse", "HEAD")
st = os.environ["SYNC_STATE"]
done = set()
if os.path.exists(st + ".map.jsonl"):
    done = {json.loads(l)["private"] for l in open(st + ".map.jsonl") if l.strip()}
if priv in done:
    sys.exit(0)
work = os.environ["FAKE_WORK"]
open(os.path.join(work, "copied.txt"), "a").write(priv + "\n")
g("add", "-A", cwd=work)
g("commit", "-q", "-m", "public copy of " + priv[:10], cwd=work)
g("push", "-q", os.environ["SYNC_MIRROR"], "HEAD:refs/heads/main", cwd=work)
pub = g("rev-parse", "HEAD", cwd=work)
open(st + ".map.jsonl", "a").write(json.dumps({"private": priv, "public": pub}) + "\n")
'''

# the public tree's own ci-local.sh: fails while $GATE_FAIL exists, counts its runs in $GATE_RUNS
FAKE_CI_LOCAL = r'''#!/bin/bash
echo run >> "$GATE_RUNS"
[ -z "${CI_LOCAL_SKIP:-}" ] || { echo "CI_LOCAL_SKIP reached the gate"; exit 3; }
if [ -e "$GATE_FAIL" ]; then echo "passed: forge"; echo "failed: slither semgrep"; exit 1; fi
echo "passed: forge slither semgrep"
echo "ci-local: all steps passed"
'''


class PublicGate(unittest.TestCase):
    """crypto-public-ci-green#2: the public copy is pushed only after the public CI's own steps (the exact tree's
    .github/scripts/ci-local.sh) pass on the exact tree that is pushed; a failing gate holds the push and alerts."""

    def setUp(self):
        self.d = d = tempfile.mkdtemp()
        self.sh = lambda *a, cwd=None: subprocess.run(list(a), cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()
        ident = ["-c", "user.name=t", "-c", "user.email=t@test.invalid", "-c", "commit.gpgsign=false"]
        self.origin, self.repo = f"{d}/origin.git", f"{d}/repo"
        self.mirror, self.public, self.work = f"{d}/mirror.git", f"{d}/public.git", f"{d}/work"
        for bare in (self.origin, self.mirror, self.public):
            self.sh("git", "init", "-q", "--bare", "-b", "main", bare)
        # the public repo counts every push it receives
        self.pushes = f"{d}/pushes.log"
        hook = f"{self.public}/hooks/post-receive"
        with open(hook, "w") as f:
            f.write(f'#!/bin/sh\ncat >> "{self.pushes}"\n')
        os.chmod(hook, 0o755)
        self.sh("git", "init", "-q", "-b", "main", self.repo)
        self.sh("git", *ident, "commit", "-q", "--allow-empty", "-m", "private", cwd=self.repo)
        self.sh("git", "remote", "add", "origin", self.origin, cwd=self.repo)
        self.sh("git", "push", "-q", "origin", "main", cwd=self.repo)
        self.sh("git", "fetch", "-q", "origin", cwd=self.repo)
        self.landed = self.sh("git", "rev-parse", "HEAD", cwd=self.repo)
        self.sh("git", "init", "-q", "-b", "main", self.work)
        for k, v in (("user.name", "t"), ("user.email", "t@test.invalid"), ("commit.gpgsign", "false")):
            self.sh("git", "config", k, v, cwd=self.work)
        os.makedirs(f"{self.work}/.github/scripts")
        with open(f"{self.work}/.github/scripts/ci-local.sh", "w") as f:
            f.write(FAKE_CI_LOCAL)
        with open(f"{d}/fake-sync.py", "w") as f:
            f.write(FAKE_SYNC)
        with open(f"{d}/sync.env", "w") as f:
            f.write(f"SYNC_STATE={d}/sync-state.json\n")
        self.fail_flag, self.runs = f"{d}/gate-fail", f"{d}/gate-runs"
        self.saved_env = {k: os.environ.get(k) for k in ("FAKE_WORK", "GATE_FAIL", "GATE_RUNS", "CI_LOCAL_SKIP")}
        os.environ.update(FAKE_WORK=self.work, GATE_FAIL=self.fail_flag, GATE_RUNS=self.runs, CI_LOCAL_SKIP="slither")
        R.CFG = dict(R.DEFAULTS, STATE_DIR=f"{d}/state", SANDBOX="1", REPO=self.repo, PUBLIC_MIRROR=self.mirror,
                     PUBLIC_REMOTE=self.public, SYNC_ENV=f"{d}/sync.env", SYNC_SCRIPT=f"{d}/fake-sync.py",
                     PUBLIC_GATE_DIR=f"{d}/public-gate")
        os.makedirs(f"{d}/state/log")
        self.sent = []
        self.saved = R.notify
        R.notify = lambda st, text, key=None, every=3600: self.sent.append((key, text))
        self.s = {"slots": [{"slot": 1, "id": "U01", "title": "one"}]}
        self.st = {"slots": {"1": {"status": "released", "landedSha": self.landed, "public": "pending",
                                   "releasedAt": "2026-12-01T15:00:00Z"}}}
        self.saved_notes = R.read_notes
        R.read_notes = lambda uid, notes_dir=None: {"public": "notes"}

    def tearDown(self):
        R.notify, R.read_notes = self.saved, self.saved_notes
        for k, v in self.saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(self.d, ignore_errors=True)

    def public_main(self):
        return subprocess.run(["git", "-C", self.public, "rev-parse", "-q", "--verify", "refs/heads/main"],
                              capture_output=True, text=True).stdout.strip()

    def push_count(self):
        return len(open(self.pushes).read().splitlines()) if os.path.exists(self.pushes) else 0

    def gate_runs(self):
        return len(open(self.runs).read().splitlines()) if os.path.exists(self.runs) else 0

    def test_failing_gate_blocks_the_push_and_alerts(self):
        open(self.fail_flag, "w").close()
        R.public_tick(self.st, self.s)
        self.assertEqual(self.gate_runs(), 1, "the exact tree's ci-local.sh ran")
        self.assertEqual(self.public_main(), "", "nothing was pushed")
        self.assertEqual(self.push_count(), 0)
        self.assertEqual(self.st["slots"]["1"]["public"], "pending")
        self.assertTrue(self.st.get("publicDown"))
        held = [t for k, t in self.sent if k == "public-gate"]
        self.assertEqual(len(held), 1, self.sent)
        self.assertIn("PUBLIC COPY HELD", held[0])
        self.assertIn("slither semgrep", held[0])

    def test_passing_gate_pushes_the_gated_tree_once(self):
        R.public_tick(self.st, self.s)
        tip = subprocess.run(["git", "-C", self.mirror, "rev-parse", "main"], capture_output=True, text=True).stdout.strip()
        self.assertEqual(self.gate_runs(), 1)
        self.assertEqual(self.public_main(), tip, "the gated tip is what public main became")
        self.assertEqual(self.push_count(), 1)
        self.assertEqual(self.st["slots"]["1"]["public"], "done")
        self.assertEqual(self.st["slots"]["1"]["publicSha"], tip)
        R.public_tick(self.st, self.s)  # nothing pending: no second gate, no second push
        self.assertEqual((self.gate_runs(), self.push_count()), (1, 1))

    def test_held_then_fixed_pushes_once(self):
        open(self.fail_flag, "w").close()
        R.public_tick(self.st, self.s)
        os.remove(self.fail_flag)
        self.st["publicGate"]["at"] = "2026-01-01T00:00:00Z"  # past the retry wait
        R.public_tick(self.st, self.s)
        self.assertEqual((self.gate_runs(), self.push_count()), (2, 1))
        self.assertEqual(self.st["slots"]["1"]["public"], "done")
        self.assertNotIn("publicDown", self.st)

    def test_failed_tree_is_not_regated_every_pass(self):
        # a failing ci-local takes long: the same tree is tried again only after PUBLIC_GATE_RETRY_MINUTES
        open(self.fail_flag, "w").close()
        R.public_tick(self.st, self.s)
        R.public_tick(self.st, self.s)
        self.assertEqual((self.gate_runs(), self.push_count()), (1, 0))

    def test_push_failure_after_a_pass_does_not_rerun_the_gate(self):
        R.CFG["PUBLIC_REMOTE"] = f"{self.d}/missing.git"
        R.public_tick(self.st, self.s)
        self.assertEqual(self.st["slots"]["1"]["public"], "pending")
        R.CFG["PUBLIC_REMOTE"] = self.public
        R.public_tick(self.st, self.s)
        self.assertEqual((self.gate_runs(), self.push_count()), (1, 1))
        self.assertEqual(self.st["slots"]["1"]["public"], "done")

    def test_missing_ci_local_refuses(self):
        os.remove(f"{self.work}/.github/scripts/ci-local.sh")
        R.public_tick(self.st, self.s)
        self.assertEqual(self.push_count(), 0)
        self.assertEqual(self.st["slots"]["1"]["public"], "pending")
        self.assertTrue(any(k == "public-gate" for k, _ in self.sent))


class SiteGate(unittest.TestCase):
    """crypto-release-hardening "No skipped tests": a slot that changes site/ (the live app, npm + vitest + next build)
    is installed, typechecked, tested and production-built with a fake npm before it ships."""

    def setUp(self):
        self.d = tempfile.mkdtemp()
        R.CFG = dict(R.DEFAULTS, STATE_DIR=self.d, SANDBOX="1", REPO=self.d)
        os.makedirs(os.path.join(self.d, "log"))
        self.g = os.path.join(self.d, "gate")
        os.makedirs(os.path.join(self.g, ".git"))
        os.makedirs(os.path.join(self.g, "site"))
        for f, body in (("package.json", "{}"), ("package-lock.json", "{\"v\":1}")):
            with open(os.path.join(self.g, "site", f), "w") as fh:
                fh.write(body)
        self.bin = os.path.join(self.d, "bin")
        os.makedirs(self.bin)
        self.calls = os.path.join(self.d, "npm-calls")
        # fake npm: logs its args, the build origin and whether node is first on PATH; `npm ci` makes node_modules;
        # a file named fail-<word> makes the subcommand <word> exit 1
        self.exe("npm", f"""#!/bin/sh
echo "$*|URL=${{NEXT_PUBLIC_SITE_URL:-}}|NODE=$(command -v node)" >> {self.calls}
[ -e "{self.d}/fail-$1" ] && {{ echo "boom in $1"; exit 1; }}
[ "$1" = ci ] && mkdir -p node_modules
exit 0
""")
        self.exe("node", "#!/bin/sh\nexit 0\n")
        self.exe("bun", "#!/bin/sh\nexit 0\n")
        R.CFG.update(GATE_DIR=self.g, BUN=os.path.join(self.bin, "bun"), NODE=os.path.join(self.bin, "node"),
                     NPM=os.path.join(self.bin, "npm"), SITE_URL="https://app.example.test/")
        self.saved_git = R.git

    def tearDown(self):
        R.git = self.saved_git

    def exe(self, name, body):
        p = os.path.join(self.bin, name)
        with open(p, "w") as f:
            f.write(body)
        os.chmod(p, 0o755)

    def gate(self, files):
        R.git = lambda *a, **k: "\n".join(files) if a[0] == "diff" else ""
        return R.gate({"slot": 7}, {"landedSha": "b" * 40})

    def npm_calls(self):
        if not os.path.exists(self.calls):
            return []
        return [l.split("|") for l in open(self.calls).read().splitlines()]

    def test_site_slot_installs_typechecks_tests_and_builds(self):
        ran = self.gate(["site/src/app/page.tsx"])
        calls = self.npm_calls()
        self.assertEqual([c[0] for c in calls], ["ci --ignore-scripts", "exec --no -- tsc --noEmit", "test", "run build"])
        self.assertEqual(calls[3][1], "URL=https://app.example.test")  # the build gets SITE_URL, trailing slash dropped
        self.assertEqual(calls[1][1], "URL=")  # only the build gets it
        self.assertTrue(all(c[2] == "NODE=" + R.CFG["NODE"] for c in calls), calls)
        self.assertEqual(ran, ["site:typecheck", "site:npm test", "site:build"])
        log = open(os.path.join(self.d, "log", "gate-07.log")).read()
        self.assertIn("(cd site; ", log)

    def test_install_only_when_the_lock_hash_changes(self):
        self.gate(["site/src/a.ts"])
        self.gate(["site/src/a.ts"])
        self.assertEqual([c[0] for c in self.npm_calls()].count("ci --ignore-scripts"), 1)
        with open(os.path.join(self.g, "site", "package-lock.json"), "w") as f:
            f.write("{\"v\":2}")
        self.gate(["site/package-lock.json"])
        self.assertEqual([c[0] for c in self.npm_calls()].count("ci --ignore-scripts"), 2)

    def test_red_test_or_build_fails_the_gate(self):
        for word in ("test", "run", "exec"):
            open(os.path.join(self.d, f"fail-{word}"), "w").close()
            with self.assertRaises(R.Fail) as e:
                self.gate(["site/src/a.ts"])
            self.assertIn("gate: site", str(e.exception))
            os.remove(os.path.join(self.d, f"fail-{word}"))

    def test_failed_install_is_transient(self):
        open(os.path.join(self.d, "fail-ci"), "w").close()
        with self.assertRaises(R.Transient) as e:
            self.gate(["site/src/a.ts"])
        self.assertIn("npm ci in site failed", str(e.exception))

    def test_missing_node_npm_or_site_url_is_transient_never_skipped(self):
        for key, val, msg in (("NODE", "/nonexistent/node", "node is not installed"),
                              ("NPM", "/nonexistent/npm", "npm is not installed"),
                              ("SITE_URL", "", "SITE_URL is not set")):
            keep = R.CFG[key]
            R.CFG[key] = val
            with self.assertRaises(R.Transient) as e:
                self.gate(["site/src/a.ts"])
            self.assertIn(msg, str(e.exception))
            R.CFG[key] = keep
        self.assertEqual(self.npm_calls(), [])

    def test_slot_without_site_changes_never_needs_node(self):
        R.CFG.update(NODE="/nonexistent/node", NPM="/nonexistent/npm", SITE_URL="")
        self.assertEqual(self.gate(["docs/x.md"]), ["no package touched (docs only)"])
        self.assertEqual(self.npm_calls(), [])


if __name__ == "__main__":
    unittest.main(verbosity=1)
