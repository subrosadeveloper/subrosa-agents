#!/usr/bin/env python3
"""One name per service: every unit named by sudoers, subrosa-deploy and subrosa-restart has a unit file in the repo,
every sudoers command is a wrapper in the repo, and each unit's state dir is /var/lib/subrosa/<unit without subrosa->.
  python3 -I app/hosting/test_service_names.py      (also runs under python3 -m pytest)
The release box install of 2026-11-28 had sudoers naming subrosa-restart (no such wrapper), subrosa-prices and
subrosa-tokenbot (no such units) and no subrosa-mcp; this test fails on any of those again."""
import os
import re
import shutil
import subprocess
import tempfile
import unittest

BACKEND = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
UNIT_DIRS = ("app/hosting", "app/scripts/token-ca/systemd", "app/scripts/release/systemd")
SBIN_DIRS = ("app/hosting/sbin", "app/scripts/release/sbin", "app/scripts/token-ca/sbin")
SUDOERS = "app/scripts/release/sudoers/subrosa-release"
DEPLOY = "app/hosting/sbin/subrosa-deploy"
RESTART = "app/hosting/sbin/subrosa-restart"


def units(root):
    out = {}
    for d in UNIT_DIRS:
        for f in sorted(os.listdir(os.path.join(root, d))):
            if f.endswith(".service"):
                out[f[: -len(".service")]] = os.path.join(root, d, f)
    return out


def wrappers(root):
    return {f for d in SBIN_DIRS if os.path.isdir(os.path.join(root, d)) for f in os.listdir(os.path.join(root, d))}


def shell_list(root, rel, var):
    m = re.search(rf'^{var}="([^"]*)"$', open(os.path.join(root, rel)).read(), re.M)
    assert m, f"{rel}: no {var}=\"...\""
    return m.group(1).split()


def sudoers_rules(root):
    """(wrapper, argument) for every /usr/local/sbin command in the sudoers file (continuation lines joined)."""
    text = re.sub(r"\\\n", " ", open(os.path.join(root, SUDOERS)).read())
    body = "\n".join(l for l in text.splitlines() if not l.lstrip().startswith("#"))
    return re.findall(r'/usr/local/sbin/([A-Za-z0-9_.-]+)(?:[ \t]+("(?:")|[a-z][a-z0-9-]*))?', body)


def problems(root):
    """Every name mismatch as one line; [] when the names agree."""
    u, w, bad = units(root), wrappers(root), []
    restart_args = set()
    for wrapper, arg in sudoers_rules(root):
        if wrapper not in w:
            bad.append(f"sudoers: /usr/local/sbin/{wrapper} is not a wrapper in {', '.join(SBIN_DIRS)}")
        if wrapper == "subrosa-restart":
            if arg not in u:
                bad.append(f"sudoers: subrosa-restart {arg or '(no argument)'} has no unit file")
            restart_args.add(arg)
    restartable = shell_list(root, RESTART, "RESTARTABLE")
    for s in restartable:
        if s not in u:
            bad.append(f"subrosa-restart: {s} has no unit file")
    if set(restartable) != restart_args:
        bad.append(f"sudoers restart names {sorted(restart_args)} != subrosa-restart RESTARTABLE {sorted(restartable)}")
    deployable = shell_list(root, DEPLOY, "DEPLOYABLE")
    for s in deployable + shell_list(root, DEPLOY, "SERVICES"):
        if s not in u or not u[s].startswith(os.path.join(root, "app/hosting") + os.sep):
            bad.append(f"subrosa-deploy: {s} has no unit file in app/hosting")
    for s in shell_list(root, DEPLOY, "SERVICES"):
        if s not in deployable:
            bad.append(f"subrosa-deploy: default service {s} is not in DEPLOYABLE")
    for s in deployable:
        if s not in restartable:
            bad.append(f"subrosa-deploy: {s} can be deployed but not restarted (subrosa-restart, sudoers)")
    for name, path in u.items():
        for rw in re.findall(r"^ReadWritePaths=(.*)$", open(path).read(), re.M):
            for p in rw.split():
                if p.startswith("/var/lib/subrosa/") and p != f"/var/lib/subrosa/{name[len('subrosa-'):]}":
                    bad.append(f"{name}.service: state dir {p} is not /var/lib/subrosa/{name[len('subrosa-'):]}")
    return bad


class ServiceNames(unittest.TestCase):
    def test_names_agree(self):
        self.assertEqual(problems(BACKEND), [])

    def test_mcp_is_covered(self):
        self.assertIn("subrosa-mcp", shell_list(BACKEND, DEPLOY, "DEPLOYABLE"))
        self.assertIn("subrosa-mcp", shell_list(BACKEND, RESTART, "RESTARTABLE"))
        self.assertIn(("subrosa-restart", "subrosa-mcp"), sudoers_rules(BACKEND))
        self.assertIn(("subrosa-deploy", '""'), sudoers_rules(BACKEND))

    def test_listener_state_dir_is_one_path(self):
        """The listener writes the spool, the path unit watches it, the root service and token_ca.py read it: one dir."""
        want = "/var/lib/subrosa/token-listen"
        files = ["app/scripts/token-ca/systemd/subrosa-token-listen.service", "app/scripts/token-ca/systemd/subrosa-token-ca.path",
                 "app/scripts/token-ca/systemd/subrosa-token-ca.service", "app/scripts/token-ca/token_ca.py", "app/scripts/token-ca/install.sh"]
        for f in files:
            text = open(os.path.join(BACKEND, f)).read()
            self.assertNotIn("/var/lib/subrosa-tokenbot", text, f)
            self.assertIn(want, text, f)

    def test_planted_mismatches_are_caught(self):
        """The 2026-11-28 install's names: each one is reported."""
        with tempfile.TemporaryDirectory() as d:
            for rel in UNIT_DIRS + SBIN_DIRS + (os.path.dirname(SUDOERS),):
                src = os.path.join(BACKEND, rel)
                if os.path.isdir(src):
                    shutil.copytree(src, os.path.join(d, rel), ignore=shutil.ignore_patterns("*.py", "__pycache__"), dirs_exist_ok=True)
            with open(os.path.join(d, SUDOERS), "a") as f:
                f.write('subrosa-release ALL=(root) NOPASSWD: /usr/local/sbin/subrosa-restart subrosa-prices, '
                        '/usr/local/sbin/subrosa-restart subrosa-tokenbot, /usr/local/sbin/subrosa-reboot ""\n')
            bad = "\n".join(problems(d))
            self.assertIn("subrosa-restart subrosa-prices has no unit file", bad)
            self.assertIn("subrosa-restart subrosa-tokenbot has no unit file", bad)
            self.assertIn("/usr/local/sbin/subrosa-reboot is not a wrapper", bad)
            os.remove(os.path.join(d, "app/hosting/subrosa-mcp.service"))
            bad = "\n".join(problems(d))
            self.assertIn("subrosa-deploy: subrosa-mcp has no unit file in app/hosting", bad)
            self.assertIn("subrosa-restart: subrosa-mcp has no unit file", bad)

    def test_restart_refuses_an_unknown_name_before_anything(self):
        for args in (["subrosa-prices"], ["subrosa-tokenbot"], ["subrosa-release"], ["subrosa-mcp", "x"], []):
            r = subprocess.run(["bash", os.path.join(BACKEND, RESTART), *args], capture_output=True, text=True)
            self.assertEqual(r.returncode, 2, (args, r.stderr))
            self.assertIn("subrosa-restart: refused:", r.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=2)
