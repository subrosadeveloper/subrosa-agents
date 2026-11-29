#!/usr/bin/env python3
"""Unit tests for release.py (stdlib only, no network, no real remote): python3 app/scripts/release/test_release.py
The whole-runner proof is the Linux sandbox (sandbox/run-sandbox.sh); these pin the rules that need no repo."""
import importlib.util
import os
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
        # the real flag is a fixed root path; on a dev machine or in tests it never exists
        self.assertFalse(os.path.exists(R.REAL_FLAG))
        with self.assertRaises(R.Refused):
            R.guard()
        os.environ[R.ARM_ENV] = "1"
        with self.assertRaises(R.Refused):
            R.guard()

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


if __name__ == "__main__":
    unittest.main(verbosity=1)
