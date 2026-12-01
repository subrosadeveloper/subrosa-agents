#!/usr/bin/env python3
"""D84: owner/make-edge-secret.sh writes the edge secret root-only on the box and only its sha256 into the operator env.
  python3 -I app/hosting/test_edge_secret.py      (also runs under python3 -m pytest)
The server side runs here against a sandbox (a stub ssh rewrites /etc and the root-only commands); the script itself
runs in a clean environment (env -i), as the owner's fresh Terminal would. Neither the secret nor its hash may reach
the output, the files keep mode 600, and a second run overwrites nothing."""
import hashlib
import os
import stat
import subprocess
import tempfile
import unittest

HOSTING = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HOSTING, "owner", "make-edge-secret.sh")


def make_stub(d, sandbox):
    """A stand-in for ssh: runs the remote script from stdin in the sandbox instead of on a server."""
    stub = os.path.join(d, "ssh-stub")
    rewrites = [
        ("/etc/", sandbox + "/etc/"), ("/usr/bin/id -u", "echo 0"), ("/usr/bin/chown root:root", ":"),
        ("/usr/bin/systemctl daemon-reload", ":"), ("/usr/bin/sha256sum", "/usr/bin/shasum -a 256"),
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
        self.envf = os.path.join(self.sandbox, "etc", "caddy", "subrosa-edge.env")
        self.dropin = os.path.join(self.sandbox, "etc", "systemd", "system", "caddy.service.d", "subrosa-edge.conf")

    def test_secret_root_only_on_the_box_hash_in_the_operator_env_neither_printed(self):
        os.makedirs(os.path.dirname(self.ope))
        with open(self.ope, "w") as f:
            f.write("ENCLAVE_OPERATOR_TOKEN_SHA256=%s\n" % ("aa" * 32))
        os.chmod(self.ope, 0o600)
        r = run(self.d, self.stub)
        self.assertEqual(r.returncode, 0, r.stderr)
        with open(self.envf) as f:
            line = f.read()
        self.assertRegex(line, r"^SUBROSA_EDGE_SECRET=[0-9a-f]{64}\n$")
        secret = line.strip().split("=", 1)[1]
        want = hashlib.sha256(secret.encode()).hexdigest()
        with open(self.ope) as f:
            ope = f.read()
        self.assertIn("ENCLAVE_OPERATOR_TOKEN_SHA256=", ope, "the existing operator env was not kept")
        self.assertIn("ENCLAVE_EDGE_SECRET_SHA256=%s\n" % want, ope)
        self.assertEqual(mode(self.envf), 0o600)
        self.assertEqual(mode(self.ope), 0o600)
        with open(self.dropin) as f:
            # the stub moved /etc into the sandbox; on the box the drop-in names /etc/caddy/subrosa-edge.env
            self.assertEqual(f.read().replace(self.sandbox, ""), "[Service]\nEnvironmentFile=/etc/caddy/subrosa-edge.env\n")
        out = r.stdout + r.stderr
        self.assertNotIn(secret, out)
        self.assertNotIn(want, out)
        self.assertIn("neither value shown", r.stdout)

    def test_a_second_run_overwrites_nothing(self):
        self.assertEqual(run(self.d, self.stub).returncode, 0)
        with open(self.envf) as f:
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
        with open(self.envf) as f:
            self.assertEqual(f.read(), before)
        with open(self.ope) as f:
            self.assertEqual(f.read(), "")
        self.assertNotIn(before.strip().split("=", 1)[1], r.stdout + r.stderr)
        self.assertTrue(ope_before)

    def test_bad_inputs_touch_nothing(self):
        for host, args in (("", ()), ("bad host;rm", ()), ("root-alias", ("99901x",))):
            r = run(self.d, self.stub, host=host, args=args)
            self.assertNotEqual(r.returncode, 0, host)
            self.assertIn("STOP:", r.stderr)
        self.assertFalse(os.path.exists(self.envf))
        self.assertFalse(os.path.exists(self.ope))

    def test_a_failed_server_step_adds_no_hash(self):
        r = run(self.d, self.stub, host="other-alias")  # the stub exits 9 for any other alias
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("server step failed", r.stderr)
        self.assertFalse(os.path.exists(self.ope) and "EDGE" in open(self.ope).read())


if __name__ == "__main__":
    unittest.main()
