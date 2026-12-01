"""subrosa-uptime: enabled units must be active and healthy by content; disabled units are "off", never a failure.
  python3 -I app/hosting/test_uptime.py      (also runs under python3 -m pytest)
Stubs systemctl, curl and pg_isready on PATH; nothing touches the host."""
import os, subprocess, tempfile, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "subrosa-uptime")

STUB_SYSTEMCTL = """#!/bin/bash
# systemctl is-enabled|is-active <unit>: answers from $STUB_ENABLED / $STUB_DOWN (space lists)
case "$1" in
  is-enabled) [ -n "$STUB_NOBUS" ] && { echo "Failed to get unit file state" >&2; exit 1; }
    case " $STUB_ENABLED " in *" $2 "*) echo enabled ;; *) echo disabled; exit 1 ;; esac ;;
  is-active) case " $STUB_DOWN " in *" $2 "*) echo failed; exit 3 ;; *) echo active ;; esac ;;
esac
"""
STUB_CURL = """#!/bin/bash
# prints $STUB_BODY for any url; a POST is recorded in $STUB_POSTS with its body (one line each)
prev=""; post=0; data=""
for a in "$@"; do [ "$prev" = --data-binary ] && data="$a"; [ "$a" = POST ] && post=1; prev="$a"; done
[ "$post" = 1 ] && { printf 'post %s\n' "$(printf '%s' "$data" | tr '\n' ' ')" >> "$STUB_POSTS"; exit 0; }
for a in "$@"; do case "$a" in *%{http_code}*) echo -n 200; exit 0 ;; esac; done
echo -n "$STUB_BODY"
"""
STUB_PG = "#!/bin/bash\nexit ${STUB_PG_RC:-0}\n"


class Uptime(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.bin = os.path.join(self.tmp.name, "bin")
        self.state = os.path.join(self.tmp.name, "state")
        os.makedirs(self.bin); os.makedirs(self.state)
        for name, body in (("systemctl", STUB_SYSTEMCTL), ("curl", STUB_CURL), ("pg_isready", STUB_PG)):
            p = os.path.join(self.bin, name)
            with open(p, "w") as f:
                f.write(body)
            os.chmod(p, 0o755)

    def tearDown(self):
        self.tmp.cleanup()

    def run_check(self, enabled, down="", body='{"ok":true}', pg_rc=0, alert="", nobus=""):
        env = {"PATH": self.bin + ":/usr/bin:/bin", "STATE_DIRECTORY": self.state, "STUB_ENABLED": enabled,
               "STUB_DOWN": down, "STUB_NOBUS": nobus, "STUB_BODY": body, "STUB_PG_RC": str(pg_rc),
               "STUB_POSTS": os.path.join(self.tmp.name, "posts"), "UPTIME_ALERT_URL": alert}
        return subprocess.run(["bash", SCRIPT], env=env, capture_output=True, text=True)

    def posts(self):
        p = os.path.join(self.tmp.name, "posts")
        return len(self.bodies())

    def bodies(self):
        p = os.path.join(self.tmp.name, "posts")
        if not os.path.exists(p):
            return []
        with open(p) as f:
            return [l[5:] for l in f.read().splitlines() if l.startswith("post ")]

    def test_all_enabled_healthy(self):
        r = self.run_check("postgresql@18-subrosa subrosa-firewall subrosa-mcp")
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertIn("ok   mcp http://127.0.0.1:3102/health", r.stdout)
        self.assertIn("off  subrosa-relayer (disabled)", r.stdout)
        self.assertIn("uptime ok", open(os.path.join(self.state, "status.txt")).read())

    def test_unreadable_state_fails(self):
        r = self.run_check("subrosa-mcp", nobus="1")
        self.assertEqual(r.returncode, 1)
        self.assertIn("FAIL subrosa-mcp unit state unreadable", r.stdout)

    def test_enabled_unit_down_fails(self):
        r = self.run_check("subrosa-mcp subrosa-relayer", down="subrosa-relayer")
        self.assertEqual(r.returncode, 1)
        self.assertIn("FAIL subrosa-relayer failed", r.stdout)

    def test_health_by_content(self):
        r = self.run_check("subrosa-mcp", body='{"ok":false}')
        self.assertEqual(r.returncode, 1)
        self.assertIn("FAIL mcp", r.stdout)

    def test_postgres_not_ready(self):
        r = self.run_check("postgresql@18-subrosa", pg_rc=2)
        self.assertEqual(r.returncode, 1)
        self.assertIn("FAIL postgres", r.stdout)

    def test_alert_only_on_flip(self):
        self.run_check("subrosa-mcp", alert="http://hook.invalid/x")          # first run: no previous state
        self.run_check("subrosa-mcp", alert="http://hook.invalid/x")          # ok -> ok
        self.assertEqual(self.posts(), 0)
        self.run_check("subrosa-mcp", down="subrosa-mcp", alert="http://hook.invalid/x")  # ok -> fail
        self.run_check("subrosa-mcp", down="subrosa-mcp", alert="http://hook.invalid/x")  # fail -> fail
        self.run_check("subrosa-mcp", alert="http://hook.invalid/x")          # fail -> ok
        self.assertEqual(self.posts(), 2)

    def test_alert_text_is_plain_words_with_three_zones(self):
        # crypto-telegram-ops: what happened, are users affected, who acts and what to do; every time in UTC, MSK and
        # the owner's zone (crypto-launch-day)
        self.run_check("subrosa-mcp subrosa-relayer", alert="http://hook.invalid/x")
        self.run_check("subrosa-mcp subrosa-relayer", down="subrosa-relayer", alert="http://hook.invalid/x")
        self.run_check("subrosa-mcp subrosa-relayer", alert="http://hook.invalid/x")
        down, up = self.bodies()
        self.assertTrue(down.startswith("Subrosa service check: 1 failing (subrosa-relayer)"), down)
        for want in ("Users:", "Who acts:", "systemctl status subrosa-relayer", " UTC ", " MSK", "Eastern"):
            self.assertIn(want, down)
        self.assertTrue(up.startswith("Subrosa services are all up again"), up)
        self.assertNotIn("\u2014", down + up)

    def test_no_alert_hook_prints_a_dry_run(self):
        self.run_check("subrosa-mcp")
        r = self.run_check("subrosa-mcp", down="subrosa-mcp")
        self.assertIn("alert (dry run, no UPTIME_ALERT_URL set): Subrosa service check: 1 failing (subrosa-mcp)", r.stdout)
        self.assertEqual(self.posts(), 0)


if __name__ == "__main__":
    unittest.main()
