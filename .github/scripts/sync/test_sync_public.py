#!/usr/bin/env python3
"""Tests for sync-public.py on throwaway repos (no network, no real keys: a fresh SSH key is made per run).

Run: python3 .github/scripts/sync/test_sync_public.py
"""
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "sync-public.py")
PUB_NAME, PUB_EMAIL = "Project Bot", "project-bot@example.invalid"
DEV_NAME, DEV_EMAIL = "Fixture Dev", "fixture-dev@example.invalid"
HOME_PATH = "/" + "Users" + "/fixtureperson/notes.txt"  # built at runtime so this file holds no home path
_spec = importlib.util.spec_from_file_location("sync_public", SCRIPT)
_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_mod)
HOME_RX = re.compile(_mod.HOME_PATH)


def run(cmd, cwd=None, env=None, check=True):
    r = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True)
    if check and r.returncode != 0:
        raise AssertionError("%s failed (%d): %s %s" % (cmd, r.returncode, r.stdout, r.stderr))
    return r


class SyncPublicTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="sync-public-test-")
        self.base_env = dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1",
                             GIT_AUTHOR_NAME=DEV_NAME, GIT_AUTHOR_EMAIL=DEV_EMAIL,
                             GIT_COMMITTER_NAME=DEV_NAME, GIT_COMMITTER_EMAIL=DEV_EMAIL)
        for k in list(self.base_env):
            if k.startswith("SYNC_"):
                del self.base_env[k]
        self.priv = os.path.join(self.tmp, "private")
        self.mirror = os.path.join(self.tmp, "public-mirror")
        self.side = os.path.join(self.tmp, "side")
        os.makedirs(self.side)
        self.key = os.path.join(self.tmp, "test_signing_key")
        run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "test", "-f", self.key])
        with open(self.key + ".pub") as f:
            pub = f.read().split()
        self.allowed = os.path.join(self.tmp, "allowed_signers")
        with open(self.allowed, "w") as f:
            f.write("%s %s %s\n" % (PUB_EMAIL, pub[0], pub[1]))
        self.forbidden = os.path.join(self.side, "forbidden.txt")
        with open(self.forbidden, "w") as f:
            f.write("# personal words\nzorblax\nquuxhandle\n")
        self.manifest = os.path.join(self.side, "manifest.json")
        with open(self.manifest, "w") as f:
            json.dump({"exclude": ["docs/**", "**/docs/**", ".audit-grade/**", "**/*RESUME*"],
                       "aiNamesAllowedIn": ["vendor/llm.ts"], "guardDenylist": "guard.denylist",
                       "forbiddenSkipPaths": ["art/*.svg"]}, f)
        self.state = os.path.join(self.side, "state.json")
        run(["git", "init", "-q", "-b", "main", self.priv], env=self.base_env)
        run(["git", "config", "commit.gpgsign", "false"], cwd=self.priv, env=self.base_env)
        self.commit({"README.md": "hello\n", "docs/private-notes.md": "plan\n", ".audit-grade/poc.t.sol": "poc\n",
                     "guard.denylist": "secretcodename\n", "app/docs/inner.md": "x\n", "RESUME.md": "r\n"}, "first")
        self.commit({"src/a.ts": "export const a = 1;\n"}, "add a")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def commit(self, files, msg, delete=()):
        for path, text in files.items():
            full = os.path.join(self.priv, path)
            os.makedirs(os.path.dirname(full), exist_ok=True)
            with open(full, "w") as f:
                f.write(text)
        for path in delete:
            os.remove(os.path.join(self.priv, path))
        run(["git", "add", "-A"], cwd=self.priv, env=self.base_env)
        run(["git", "commit", "-q", "--allow-empty", "-m", msg], cwd=self.priv, env=self.base_env)
        return run(["git", "rev-parse", "HEAD"], cwd=self.priv, env=self.base_env).stdout.strip()

    def sync(self, *args, extra=None):
        env = dict(self.base_env, SYNC_PUBLIC_NAME=PUB_NAME, SYNC_PUBLIC_EMAIL=PUB_EMAIL, SYNC_SIGNING_KEY=self.key,
                   SYNC_MIRROR=self.mirror, SYNC_FORBIDDEN_FILE=self.forbidden, SYNC_STATE=self.state,
                   SYNC_MANIFEST=self.manifest, SYNC_SCRUB_FILE=os.path.join(self.side, "scrub.json"))
        env.update(extra or {})
        return run([sys.executable, SCRIPT, *args], cwd=self.priv, env=env, check=False)

    def mirror_git(self, *args):
        return run(["git", *args], cwd=self.mirror, env=self.base_env).stdout

    def snapshot(self):
        snap = {}
        for name, repo in (("priv", self.priv), ("mirror", self.mirror)):
            if os.path.isdir(repo):
                snap[name + "-refs"] = run(["git", "for-each-ref"], cwd=repo, env=self.base_env).stdout
                snap[name + "-objects"] = run(["git", "count-objects", "-v"], cwd=repo, env=self.base_env).stdout
                snap[name + "-remotes"] = run(["git", "remote", "-v"], cwd=repo, env=self.base_env).stdout
            else:
                snap[name] = "absent"
        snap["side"] = sorted(os.listdir(self.side))
        snap["state"] = open(self.state).read() if os.path.exists(self.state) else None
        return snap

    def assert_refused(self, r, needle):
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn("refusing to publish", r.stderr)
        self.assertIn(needle, r.stderr)
        self.assertFalse(os.path.exists(self.state), "state written on a refused run")
        if os.path.isdir(self.mirror):
            self.assertEqual(run(["git", "for-each-ref"], cwd=self.mirror, env=self.base_env).stdout, "")

    # forbidden words
    def test_personal_word_in_message_refused(self):
        self.commit({"src/b.ts": "1\n"}, "fix thing for Zorblax")
        self.assert_refused(self.sync(), "message: personal word")

    def test_ai_name_in_message_refused(self):
        self.commit({"src/b.ts": "1\n"}, "tidy, suggested by Claude")
        self.assert_refused(self.sync(), "message: AI tool name")

    def test_ai_credit_trailer_dropped(self):
        self.commit({"src/b.ts": "1\n"}, "feature b\n\nCo-Authored-By: Claude <noreply@example.invalid>")
        r = self.sync()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertNotIn("co-authored", self.mirror_git("log", "--format=%B").lower())

    def test_personal_word_in_file_refused_even_if_deleted_later(self):
        self.commit({"src/b.ts": "// ping quuxhandle\n"}, "add b")
        self.commit({}, "remove b", delete=["src/b.ts"])
        self.assert_refused(self.sync(), "file src/b.ts: personal word")

    def test_home_path_in_file_refused(self):
        self.commit({"src/c.ts": "const p = '%s';\n" % HOME_PATH}, "add c")
        self.assert_refused(self.sync(), "file src/c.ts: home path")

    def test_absolute_home_paths_refused_in_every_form(self):
        u, h = "/" + "Users" + "/", "/" + "home" + "/"  # built at runtime so this file holds no home path
        forms = [u + "alice/x", h + "bob/y", "file://" + u + "alice", "C:" + u + "alice", '"~/..' + u + 'alice"', "~/../.." + h + "erin",
                 "(" + h + "carol)", "'" + u + "dave'"]
        for i, form in enumerate(forms):
            with self.subTest(form=form):
                self.assertTrue(HOME_RX.search(form), form)
        self.commit({"src/h%d.ts" % i: "const p = %r;\n" % f for i, f in enumerate(forms)}, "add h")
        r = self.sync("--dry-run")
        for i in range(len(forms)):
            self.assertIn("file src/h%d.ts: home path" % i, r.stderr)
        self.assertEqual(r.returncode, 1)

    def test_relative_folder_named_home_allowed(self):
        paths = ["site/src/views/" + "home" + "/hero.tsx", "./" + "home" + "/x", "src/" + "Users" + "/list.ts"]
        for p in paths:
            self.assertIsNone(HOME_RX.search(p), p)
        self.commit({"src/imports.ts": "".join("import x%d from '%s';\n" % (i, p) for i, p in enumerate(paths))},
                    "add imports")
        r = self.sync()
        self.assertEqual(r.returncode, 0, r.stderr)

    def test_private_author_identity_in_file_refused(self):
        self.commit({"src/d.md": "maintained by %s\n" % DEV_NAME}, "add d")
        self.assert_refused(self.sync(), "file src/d.md: personal word")

    def test_ai_name_in_file_refused_outside_allowlist_only(self):
        self.commit({"vendor/llm.ts": "export const vendor = 'anthropic';\n"}, "add llm vendor")
        self.assertEqual(self.sync("--dry-run").returncode, 0)
        self.commit({"src/e.ts": "// written with copilot\n"}, "add e")
        self.assert_refused(self.sync(), "file src/e.ts: AI tool name")

    def test_allowlist_does_not_skip_personal_words(self):
        self.commit({"vendor/llm.ts": "// zorblax\n"}, "add llm")
        self.assert_refused(self.sync(), "file vendor/llm.ts: personal word")

    def test_generated_art_drawing_data_is_skipped_but_its_text_is_not(self):
        # Lemniscate held a public copy when the word scan matched letters inside generated slot art
        art = '<svg><path d="M0 0L1 1 zorblax secretcodename"/><polygon points="1,2 quuxhandle"/>' \
              '<image href="data:image/png;base64,AAzorblax+/="/></svg>\n'
        self.commit({"art/dots.svg": art}, "add art")
        self.assertEqual(self.sync("--dry-run").returncode, 0)
        self.commit({"art/titled.svg": "<svg><title>zorblax</title></svg>\n"}, "add titled art")
        self.assert_refused(self.sync(), "file art/titled.svg: personal word")

    def test_drawing_data_outside_the_art_paths_is_still_scanned(self):
        self.commit({"src/icon.svg": '<svg><path d="M0 0 zorblax"/></svg>\n'}, "add icon")
        self.assert_refused(self.sync(), "file src/icon.svg: personal word")

    def test_home_path_in_art_drawing_data_refused(self):
        self.commit({"art/p.svg": '<svg><path d="%s"/></svg>\n' % HOME_PATH}, "add p")
        self.assert_refused(self.sync(), "file art/p.svg: home path")

    def test_guard_denylist_word_in_file_refused(self):
        self.commit({"src/f.ts": "// SecretCodeName\n"}, "add f")
        self.assert_refused(self.sync(), "file src/f.ts: private word")

    def test_forbidden_word_in_path_name_refused(self):
        self.commit({"src/zorblax.ts": "1\n"}, "add file")
        self.assert_refused(self.sync(), "path name src/zorblax.ts")

    def test_scrub_rules_clean_message_and_file(self):
        with open(os.path.join(self.side, "scrub.json"), "w") as f:
            json.dump({"Zorblax": "the owner"}, f)
        self.commit({"src/g.md": "thanks Zorblax\n"}, "credit Zorblax")
        r = self.sync()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("thanks the owner", self.mirror_git("show", "main:src/g.md"))
        self.assertNotIn("zorblax", self.mirror_git("log", "-p", "--all").lower())

    def test_missing_forbidden_file_refused(self):
        r = self.sync(extra={"SYNC_FORBIDDEN_FILE": os.path.join(self.side, "nope.txt")})
        self.assertEqual(r.returncode, 2)
        self.assertIn("forbidden-words file", r.stderr)
        self.assertFalse(os.path.exists(self.mirror))

    # exclusions, identity, signatures
    def test_excluded_paths_absent_and_commits_signed(self):
        r = self.sync()
        self.assertEqual(r.returncode, 0, r.stderr)
        names = set(self.mirror_git("log", "--all", "--name-only", "--format=").split())
        self.assertEqual(names, {"README.md", "guard.denylist", "src/a.ts"})
        objs = self.mirror_git("cat-file", "--batch-all-objects", "--batch-check")
        for p in ("docs/private-notes.md", ".audit-grade/poc.t.sol", "app/docs/inner.md", "RESUME.md"):
            blob = run(["git", "rev-parse", "main:" + p], cwd=self.priv, env=self.base_env).stdout.strip()
            self.assertNotIn(blob, objs, p + " blob reached the mirror")
        ids = set(self.mirror_git("log", "--format=%an|%ae|%cn|%ce").split("\n")) - {""}
        self.assertEqual(ids, {"%s|%s|%s|%s" % (PUB_NAME, PUB_EMAIL, PUB_NAME, PUB_EMAIL)})
        for sha in self.mirror_git("rev-list", "main").split():
            v = run(["git", "-c", "gpg.ssh.allowedSignersFile=" + self.allowed, "verify-commit", sha],
                    cwd=self.mirror, env=self.base_env, check=False)
            self.assertEqual(v.returncode, 0, v.stderr)
        self.assertNotIn("test_signing_key", r.stdout + r.stderr)

    def test_never_pushes_or_adds_remote_and_prints_owner_command(self):
        r = self.sync(extra={"SYNC_PUBLIC_URL": "git@example.invalid:project/public.git"})
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.mirror_git("remote", "-v"), "")
        self.assertEqual(run(["git", "remote", "-v"], cwd=self.priv, env=self.base_env).stdout, "")
        self.assertEqual(run(["git", "for-each-ref", "refs/sync-public"], cwd=self.priv, env=self.base_env).stdout, "")
        last = r.stdout.strip().splitlines()[-1].strip()
        self.assertEqual(last, "git -C %s push git@example.invalid:project/public.git main:main" % self.mirror)

    # incremental
    def test_second_run_is_incremental(self):
        self.assertEqual(self.sync().returncode, 0)
        first = self.mirror_git("rev-list", "main").split()
        self.assertEqual(len(first), 2)
        self.commit({"src/h.ts": "1\n"}, "add h")
        self.commit({"docs/more.md": "private\n"}, "private notes only")
        r = self.sync()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("synced 2 private commit(s) into 1 signed public commit(s) (1 skipped", r.stdout)
        after = self.mirror_git("rev-list", "main").split()
        self.assertEqual(after[1:], first, "earlier public commits were rewritten")
        st = json.load(open(self.state))
        self.assertEqual(st["publicSha"], after[0])
        self.assertEqual(st["privateSha"], run(["git", "rev-parse", "main"], cwd=self.priv, env=self.base_env).stdout.strip())
        r3 = self.sync()
        self.assertEqual(r3.returncode, 0)
        self.assertIn("nothing to sync", r3.stdout)
        self.assertEqual(self.mirror_git("rev-list", "main").split(), after)

    def test_commit_made_in_mirror_stops_the_sync(self):
        self.assertEqual(self.sync().returncode, 0)
        tree = self.mirror_git("rev-parse", "main^{tree}").strip()
        sha = run(["git", "commit-tree", tree, "-p", "main", "-m", "direct"], cwd=self.mirror, env=self.base_env).stdout.strip()
        self.mirror_git("update-ref", "refs/heads/main", sha)
        self.commit({"src/i.ts": "1\n"}, "add i")
        r = self.sync()
        self.assertEqual(r.returncode, 1)
        self.assertIn("someone committed there", r.stderr)

    # dry run
    def test_dry_run_changes_nothing(self):
        before = self.snapshot()
        r = self.sync("--dry-run")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("would copy", r.stdout)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.sync().returncode, 0)
        self.commit({"src/j.ts": "1\n"}, "add j")
        before = self.snapshot()
        r = self.sync("--dry-run")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("1 private commit(s) would be copied", r.stdout)
        self.assertEqual(self.snapshot(), before)

    def test_dry_run_reports_refusals(self):
        self.commit({"src/k.ts": "// zorblax\n"}, "add k")
        before = self.snapshot()
        r = self.sync("--dry-run")
        self.assertEqual(r.returncode, 1)
        self.assertIn("file src/k.ts: personal word", r.stderr)
        self.assertEqual(self.snapshot(), before)

    # public CHANGELOG.md entries from the release runner
    def write_changelog(self, entries):
        path = os.path.join(self.side, "changelog.json")
        with open(path, "w") as f:
            json.dump(entries, f)
        return {"SYNC_CHANGELOG": path}

    def public_file(self, rev, path="CHANGELOG.md"):
        return run(["git", "show", "%s:%s" % (rev, path)], cwd=self.mirror, env=self.base_env, check=False).stdout

    def test_changelog_entry_lands_in_the_updates_own_public_commit(self):
        self.commit({"CHANGELOG.md": "# Changelog\n\nIntro line.\n\n## Unreleased\n\n- older work\n"}, "changelog")
        self.assertEqual(self.sync().returncode, 0)
        u1 = self.commit({"src/u1.ts": "1\n"}, "feat: update one")
        u2 = self.commit({"docs/only.md": "x\n"}, "docs: private only update")
        later = self.commit({"src/later.ts": "1\n"}, "later work")
        ex = self.write_changelog([
            {"slot": 1, "title": "First thing", "private": u1, "date": "2026-12-01", "notes": "Plain notes one."},
            {"slot": 2, "title": "Second thing", "private": u2, "date": "2026-12-01", "notes": "Plain notes two."},
            {"slot": 1, "title": "dup", "private": u1, "date": "2026-12-02", "notes": "dup"},
            {"slot": 3, "title": "Not landed", "private": "0" * 40, "date": "2026-12-01", "notes": ""}])
        r = self.sync(extra=ex)
        self.assertEqual(r.returncode, 0, r.stderr)
        mp = {}
        for line in open(self.state + ".map.jsonl"):
            x = json.loads(line)
            mp[x["private"]] = x["public"]
        one = self.public_file(mp[u1])
        self.assertIn("## Update 1: First thing\n\nReleased 2026-12-01.\n\nPlain notes one.", one)
        self.assertNotIn("Update 2", one)
        self.assertLess(one.index("Intro line."), one.index("## Update 1:"))
        self.assertLess(one.index("## Update 1:"), one.index("## Unreleased"))
        # a private-only update still gets a public commit: its changelog entry is a public change
        two = self.public_file(mp[u2])
        self.assertLess(two.index("## Update 2: Second thing"), two.index("## Update 1: First thing"))
        tip = self.public_file("main")
        self.assertEqual(tip.count("## Update 1:"), 1)
        self.assertEqual(tip.count("## Update 2:"), 1)
        self.assertNotIn("Not landed", tip)
        self.assertNotIn("dup", tip)
        self.assertEqual(mp[later], self.mirror_git("rev-parse", "main").strip())
        # retry with the same list: nothing new, nothing written twice; a later commit keeps both entries once
        r2 = self.sync(extra=ex)
        self.assertIn("nothing to sync", r2.stdout)
        self.commit({"src/more.ts": "1\n"}, "more work")
        self.assertEqual(self.sync(extra=ex).returncode, 0)
        tip = self.public_file("main")
        self.assertEqual((tip.count("## Update 1:"), tip.count("## Update 2:")), (1, 1))
        # the private CHANGELOG.md is unchanged
        self.assertNotIn("Update 1", run(["git", "show", "main:CHANGELOG.md"], cwd=self.priv, env=self.base_env).stdout)

    def test_changelog_without_entries_is_the_private_file(self):
        self.commit({"CHANGELOG.md": "# Changelog\n\n## Unreleased\n"}, "changelog")
        r = self.sync(extra=self.write_changelog([]))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.public_file("main"), "# Changelog\n\n## Unreleased\n")

    def test_forbidden_word_in_changelog_entry_refused(self):
        u = self.commit({"src/u.ts": "1\n"}, "feat: u")
        r = self.sync(extra=self.write_changelog(
            [{"slot": 1, "title": "Thanks zorblax", "private": u, "date": "2026-12-01", "notes": ""}]))
        self.assert_refused(r, "changelog entries: personal word")


if __name__ == "__main__":
    unittest.main(verbosity=1)
