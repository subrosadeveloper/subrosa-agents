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


if __name__ == "__main__":
    unittest.main(verbosity=1)
