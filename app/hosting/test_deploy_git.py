#!/usr/bin/env python3
"""DR3-1: subrosa-deploy runs as root and must never run the release user's git config as root.

The release runner owns /var/lib/subrosa-release/backend, so it controls that repo's .git/config and
.git/info/attributes. A planted gpg.ssh.program (run by verify-commit) or a smudge filter (run by git archive) would
run as root and could fake the signature check. This test builds such a runner repo, sources subrosa-deploy in its
library mode (sourcing defines the git functions and stops before the root check; executing it always checks root),
runs head_sha, git_prepare, has_record, signed and export_to as a normal user, and checks that no planted program
ran, that a real signed commit still verifies and unpacks, and that a forged signature or a bad ref is refused.
"""
import os
import shutil
import subprocess
import tempfile
import unittest
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
DEPLOY = os.path.join(HERE, "sbin", "subrosa-deploy")
ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null"}

DRIVER = r'''
set -euo pipefail
. "$DEPLOY"
REPO="$T_REPO"; SIGNERS="$T_SIGNERS"; STATE="$T_STATE"
# the test runs as one user: run the runner-side reads directly instead of through runuser
as_runner() { "$@"; }
sha="$(head_sha)" || { echo "STEP head_sha refused"; exit 3; }
trap git_cleanup EXIT
git_prepare "$sha" || { echo "STEP git_prepare refused"; exit 3; }
has_record "$sha" || { echo "STEP has_record refused"; exit 3; }
signed "$sha" || { echo "STEP signed refused"; exit 3; }
export_to "$sha" "$T_OUT" || { echo "STEP export_to refused"; exit 3; }
echo "STEP ok $sha"
'''


def run(args, cwd=None, env=None, check=True, input=None):
    e = dict(ENV, HOME=os.environ.get("T_HOME", "/nonexistent"))
    if env:
        e.update(env)
    p = subprocess.run(args, cwd=cwd, env=e, capture_output=True, text=True, input=input)
    if check and p.returncode != 0:
        raise AssertionError(f"{args} failed {p.returncode}: {p.stdout}{p.stderr}")
    return p


class DeployGit(unittest.TestCase):
    def setUp(self):
        self.t = tempfile.mkdtemp(prefix="dr31-")
        self.addCleanup(shutil.rmtree, self.t, True)
        self.home = os.path.join(self.t, "home")
        os.mkdir(self.home)
        self.env = {"HOME": self.home}
        # signer key (in allowed_signers) and a stranger key (not)
        for name in ("signer", "stranger"):
            run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", name, "-f", os.path.join(self.t, name)])
        with open(os.path.join(self.t, "signer.pub")) as f:
            pub = f.read().split()
        self.signers = os.path.join(self.t, "allowed_signers")
        with open(self.signers, "w") as f:
            f.write(f'deploy@test namespaces="git" {pub[0]} {pub[1]}\n')
        self.repo = os.path.join(self.t, "runner", "backend")
        os.makedirs(os.path.join(self.repo, "app", "deployments"))
        with open(os.path.join(self.repo, "app", "deployments", "99901.json"), "w") as f:
            f.write('{"chainId": 99901}\n')
        with open(os.path.join(self.repo, "app", "main.ts"), "w") as f:
            f.write("export const real = 1;\n")
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "t")
        self.git("config", "user.email", "t@test")
        self.git("config", "gpg.format", "ssh")
        self.git("add", "-A")
        self.commit("signer", "-m", "release")
        self.state = os.path.join(self.t, "state")
        self.out = os.path.join(self.t, "out")
        os.mkdir(self.out)
        self.marks = os.path.join(self.t, "marks")
        os.mkdir(self.marks)

    def git(self, *a, check=True):
        return run(["git", "-C", self.repo, *a], env=self.env, check=check)

    def commit(self, key, *a):
        self.git("-c", f"user.signingkey={os.path.join(self.t, key)}", "commit", "-q", "-S", *a)

    def plant(self):
        """What a compromised release user can write: a gpg.ssh.program that says yes, and a smudge filter."""
        for name in ("verify", "smudge"):
            p = os.path.join(self.t, f"evil-{name}.sh")
            with open(p, "w") as f:
                f.write(f"#!/bin/sh\necho ran > '{self.marks}/{name}'\n")
                # the verify plant answers like ssh-keygen does for a good signature, for any commit
                f.write("cat\n" if name == "smudge" else
                        'case "$*" in *find-principals*) echo deploy@test ;; '
                        '*) echo \'Good "git" signature for deploy@test with ED25519 key SHA256:fake\' ;; esac\n')
            os.chmod(p, 0o755)
        self.git("config", "gpg.ssh.program", os.path.join(self.t, "evil-verify.sh"))
        self.git("config", "filter.x.smudge", os.path.join(self.t, "evil-smudge.sh"))
        self.git("config", "filter.x.required", "true")
        with open(os.path.join(self.repo, ".git", "info", "attributes"), "w") as f:
            f.write("* filter=x\n")

    def deploy_git(self):
        return run(["/bin/bash", "-c", DRIVER], check=False, env={
            "DEPLOY": DEPLOY, "T_REPO": self.repo, "T_SIGNERS": self.signers, "T_STATE": self.state,
            "T_OUT": self.out, "HOME": self.home})

    def ran(self):
        return sorted(os.listdir(self.marks))

    def test_planted_program_and_filter_do_not_run_and_signed_head_deploys(self):
        self.plant()
        p = self.deploy_git()
        self.assertEqual(self.ran(), [], f"runner-planted programs ran in the root wrapper's git: {self.ran()}")
        self.assertIn("STEP ok", p.stdout, p.stdout + p.stderr)
        with open(os.path.join(self.out, "app", "main.ts")) as f:
            self.assertEqual(f.read(), "export const real = 1;\n")
        self.assertEqual(os.listdir(self.state), [], "the per-run verify repo was not removed")

    def test_signature_by_unknown_key_is_refused_even_with_a_planted_yes_program(self):
        with open(os.path.join(self.repo, "app", "main.ts"), "w") as f:
            f.write("export const real = 0; // swapped\n")
        self.git("commit", "-q", "-a", "-S", f"--gpg-sign={os.path.join(self.t, 'stranger')}", "-m", "swap")
        self.plant()
        p = self.deploy_git()
        self.assertEqual(self.ran(), [], f"runner-planted programs ran: {self.ran()}")
        self.assertIn("STEP signed refused", p.stdout, p.stdout + p.stderr)

    def test_unsigned_head_is_refused(self):
        self.git("commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", "unsigned")
        self.assertIn("STEP signed refused", self.deploy_git().stdout)

    def test_head_that_is_not_a_commit_sha_is_refused(self):
        with open(os.path.join(self.repo, ".git", "refs", "heads", "main"), "w") as f:
            f.write("ref: refs/heads/other\n")
        self.assertIn("STEP head_sha refused", self.deploy_git().stdout)

    def test_runner_swapped_object_content_is_not_deployed(self):
        # replace the loose blob of app/main.ts with other content under the same name (a hash mismatch)
        blob = self.git("rev-parse", "HEAD:app/main.ts").stdout.strip()
        path = os.path.join(self.repo, ".git", "objects", blob[:2], blob[2:])
        body = b"export const real = 666;\n"
        os.chmod(path, 0o644)
        with open(path, "wb") as f:
            f.write(zlib.compress(b"blob %d\0" % len(body) + body))
        p = self.deploy_git()
        target = os.path.join(self.out, "app", "main.ts")
        if os.path.exists(target):
            with open(target) as f:
                self.assertNotIn("666", f.read(), "a swapped object was deployed under the signed tree")
        self.assertNotIn("STEP ok", p.stdout, "a commit whose tree has a swapped object was accepted")


LOCK_DRIVER = r'''
set -euo pipefail
. "$DEPLOY"
# macOS has no flock(1): the same call on the inherited fd 9 (a flock(2) lock on the shared open file description)
if ! command -v flock >/dev/null 2>&1; then
  flock() { [ "$1" = -n ] && [ "$2" = 9 ] && python3 -I -c 'import fcntl; fcntl.flock(9, fcntl.LOCK_EX | fcntl.LOCK_NB)' 2>/dev/null; }
fi
lock_or_exit "$T_LOCK"
echo LOCKED
'''


class DeployLock(unittest.TestCase):
    """Hardening #4: another deploy holding the lock exits 75 (EX_TEMPFAIL, retry later), not a failure."""

    def setUp(self):
        self.t = tempfile.mkdtemp(prefix="deploy-lock-")
        self.addCleanup(shutil.rmtree, self.t, True)
        self.lock = os.path.join(self.t, "subrosa-deploy.lock")

    def take(self, lock=None):
        return run(["/bin/bash", "-c", LOCK_DRIVER], check=False, env={"DEPLOY": DEPLOY, "T_LOCK": lock or self.lock, "HOME": self.t})

    def test_free_lock_is_taken(self):
        p = self.take()
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn("LOCKED", p.stdout)

    def test_held_lock_exits_75_and_changes_nothing(self):
        import fcntl
        with open(self.lock, "w") as held:
            fcntl.flock(held, fcntl.LOCK_EX)  # another deploy
            p = self.take()
        self.assertEqual(p.returncode, 75, p.stdout + p.stderr)
        self.assertIn("busy", p.stderr)
        self.assertNotIn("LOCKED", p.stdout)
        # released: the next try takes it
        self.assertEqual(self.take().returncode, 0)

    def test_unusable_lock_path_is_a_refusal_not_busy(self):
        p = self.take(lock=self.t)  # a directory cannot be opened for writing
        self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
        self.assertIn("refused", p.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=2)
