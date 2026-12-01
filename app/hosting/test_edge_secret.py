#!/usr/bin/env python3
"""D84: owner/make-edge-secret.sh writes the edge secret on the box as a Caddy import file readable by root and the
caddy group only, and only its sha256 into the operator env.
  python3 -I app/hosting/test_edge_secret.py      (also runs under python3 -m pytest)
The server side runs here against a sandbox (a stub ssh rewrites /etc and the root-only commands); the script itself
runs in a clean environment (env -i), as the owner's fresh Terminal would. Neither the secret nor its hash may reach
the output, a second run overwrites nothing, and nothing touches systemd: the box Caddy is shared (Overdrive), so
Subrosa reloads it and never restarts it. No README or script may tell anyone to restart Caddy."""
import hashlib
import os
import re
import stat
import subprocess
import tempfile
import unittest

HOSTING = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HOSTING, "owner", "make-edge-secret.sh")
APP = os.path.dirname(HOSTING)
SNIPPET_LINE = re.compile(r'^\theader_up x-subrosa-edge "([0-9a-f]{64})"$')


def make_stub(d, sandbox, caddy_group=True):
    """A stand-in for ssh: runs the remote script from stdin in the sandbox instead of on a server. Any systemctl call
    fails the run (the stub maps it to a command that exits 97)."""
    stub = os.path.join(d, "ssh-stub")
    rewrites = [
        ("/etc/", sandbox + "/etc/"), ("/usr/bin/id -u", "echo 0"), ("/usr/bin/chown root:caddy", ":"),
        ("/usr/bin/getent group caddy", ":" if caddy_group else "false"),
        ("/usr/bin/systemctl", "exit 97;"), ("/usr/bin/sha256sum", "/usr/bin/shasum -a 256"),
        ("/usr/bin/mkdir", "/bin/mkdir"), ("/usr/bin/chmod", "/bin/chmod"), ("/usr/bin/mv", "/bin/mv"),
    ]
    sed = " ".join("-e 's#%s#%s#g'" % (a, b) for a, b in rewrites)
    with open(stub, "w") as f:
        f.write("#!/bin/bash\n[ \"$1\" = root-alias ] || exit 9\n[ \"$2 $3\" = \"/bin/bash -s\" ] || exit 9\n"
                "/usr/bin/sed %s | /bin/bash -s\n" % sed)
    os.chmod(stub, 0o755)
    return stub


def run(d, stub, host="root-alias", args=()):
    env = {"HOME": os.path.join(d, "home"), "SUBROSA_SSH": host, "SUBROSA_EDGE_SSH": stub}
    os.makedirs(env["HOME"], exist_ok=True)
    return subprocess.run(["/usr/bin/env", "-i"] + ["%s=%s" % kv for kv in env.items()] + ["/bin/bash", SCRIPT] + list(args),
                          capture_output=True, text=True)


def mode(p):
    return stat.S_IMODE(os.stat(p).st_mode)


class EdgeSecret(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp(prefix="edge-secret-")
        self.sandbox = os.path.join(self.d, "box")
        self.stub = make_stub(self.d, self.sandbox)
        self.ope = os.path.join(self.d, "home", ".subrosa", "phala", "99901.operator.env")
        self.snip = os.path.join(self.sandbox, "etc", "caddy", "subrosa-edge.caddy")
        self.envf = os.path.join(self.sandbox, "etc", "caddy", "subrosa-edge.env")
        self.systemd = os.path.join(self.sandbox, "etc", "systemd")

    def secret_of(self):
        with open(self.snip) as f:
            lines = [l for l in f.read().split("\n") if l and not l.startswith("#")]
        self.assertEqual(len(lines), 1, "the import file holds exactly one directive")
        m = SNIPPET_LINE.match(lines[0])
        self.assertIsNotNone(m, "the import file is one header_up x-subrosa-edge line with a 64-hex value")
        return m.group(1)

    def test_secret_root_only_on_the_box_hash_in_the_operator_env_neither_printed(self):
        os.makedirs(os.path.dirname(self.ope))
        with open(self.ope, "w") as f:
            f.write("ENCLAVE_OPERATOR_TOKEN_SHA256=%s\n" % ("aa" * 32))
        os.chmod(self.ope, 0o600)
        r = run(self.d, self.stub)
        self.assertEqual(r.returncode, 0, r.stderr)
        secret = self.secret_of()
        want = hashlib.sha256(secret.encode()).hexdigest()
        with open(self.ope) as f:
            ope = f.read()
        self.assertIn("ENCLAVE_OPERATOR_TOKEN_SHA256=", ope, "the existing operator env was not kept")
        self.assertIn("ENCLAVE_EDGE_SECRET_SHA256=%s\n" % want, ope)
        # Caddy runs as user caddy and `systemctl reload caddy` adapts the config as that user: root:caddy 640
        self.assertEqual(mode(self.snip), 0o640)
        self.assertEqual(mode(self.ope), 0o600)
        # no env file, no systemd drop-in: a reload reads the import file, nothing needs a restart
        self.assertFalse(os.path.exists(self.envf))
        self.assertFalse(os.path.exists(self.systemd))
        out = r.stdout + r.stderr
        self.assertNotIn(secret, out)
        self.assertNotIn(want, out)
        self.assertIn("neither value shown", r.stdout)

    def test_a_second_run_overwrites_nothing(self):
        self.assertEqual(run(self.d, self.stub).returncode, 0)
        with open(self.snip) as f:
            before = f.read()
        with open(self.ope) as f:
            ope_before = f.read()
        r = run(self.d, self.stub)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("already has ENCLAVE_EDGE_SECRET_SHA256", r.stderr)
        with open(self.ope, "w") as f:  # operator env lost its line, the box still has a secret: still refused
            f.write("")
        r = run(self.d, self.stub)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("exists", r.stderr)
        with open(self.snip) as f:
            self.assertEqual(f.read(), before)
        with open(self.ope) as f:
            self.assertEqual(f.read(), "")
        self.assertNotIn(self.secret_of(), r.stdout + r.stderr)
        self.assertTrue(ope_before)

    def test_bad_inputs_touch_nothing(self):
        for host, args in (("", ()), ("bad host;rm", ()), ("root-alias", ("99901x",))):
            r = run(self.d, self.stub, host=host, args=args)
            self.assertNotEqual(r.returncode, 0, host)
            self.assertIn("STOP:", r.stderr)
        self.assertFalse(os.path.exists(self.snip))
        self.assertFalse(os.path.exists(self.ope))

    def test_no_caddy_group_writes_nothing(self):
        stub = make_stub(self.d, self.sandbox, caddy_group=False)
        r = run(self.d, stub)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("caddy group", r.stderr)
        self.assertFalse(os.path.exists(self.snip))
        self.assertFalse(os.path.exists(self.ope) and "EDGE" in open(self.ope).read())

    def test_the_server_step_is_root_caddy_640_and_never_calls_systemctl(self):
        with open(SCRIPT) as f:
            text = f.read()
        self.assertIn("/usr/bin/chown root:caddy ", text)
        self.assertIn("/usr/bin/chmod 640 ", text)
        self.assertNotIn("systemctl", text)
        self.assertNotIn("EnvironmentFile", text)
        self.assertNotIn("caddy.service.d", text)

    def test_a_failed_server_step_adds_no_hash(self):
        r = run(self.d, self.stub, host="other-alias")  # the stub exits 9 for any other alias
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("server step failed", r.stderr)
        self.assertFalse(os.path.exists(self.ope) and "EDGE" in open(self.ope).read())


class NeverRestartCaddy(unittest.TestCase):
    """The box Caddy also serves Overdrive: a restart drops its traffic. Subrosa reloads only."""
    FILES = ["hosting/README.md", "scripts/deploy/README.md", "hosting/api.Caddyfile", "hosting/mcp.Caddyfile"]
    RESTART = re.compile(r"restart\W+caddy|caddy\W+restart|restart\s+it\s+once|\{env\.SUBROSA_EDGE_SECRET\}", re.I)

    def files(self):
        out = [os.path.join(APP, p) for p in self.FILES]
        for d in ("hosting", "hosting/owner", "hosting/sbin", "scripts/deploy"):
            for n in sorted(os.listdir(os.path.join(APP, d))):
                p = os.path.join(APP, d, n)
                if os.path.isfile(p) and (n.endswith(".sh") or d.endswith("sbin")):
                    out.append(p)
        return out

    def test_no_readme_or_script_restarts_caddy(self):
        hits = []
        for p in self.files():
            with open(p) as f:
                for i, line in enumerate(f, 1):
                    if self.RESTART.search(line):
                        hits.append("%s:%d: %s" % (os.path.relpath(p, APP), i, line.strip()))
        self.assertEqual(hits, [], "Subrosa never restarts the shared Caddy (reload only):\n" + "\n".join(hits))
        self.assertGreater(len(self.files()), 6)

    def test_the_install_steps_reload_and_validate(self):
        with open(os.path.join(APP, "scripts/deploy/README.md")) as f:
            deploy = f.read()
        for want in ("caddy validate --config /etc/caddy/Caddyfile", "systemctl reload caddy", "subrosa-edge.caddy"):
            self.assertTrue(want in deploy, "app/scripts/deploy/README.md lacks %r" % want)


if __name__ == "__main__":
    unittest.main()
