#!/usr/bin/env python3
"""Tests for the root wrappers subrosa-release-ghrelease, subrosa-release-vercel and subrosa-release-enclave and the owner Vercel token script
(stdlib only, local fake GitHub and Vercel APIs, no network):
  python3 -I app/scripts/release/test_wrappers.py
The wrapper runs as root and reads posters from POSTERS_DIR, a folder the release user owns. It must upload only a
real PNG that is a plain file there: never follow a link (or read any other file) that the release user planted, or a
root-only file such as /etc/subrosa-release/env (GH_TOKEN, TG_TOKEN) ends up as a public release asset."""
import http.server
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
WRAPPER = os.path.join(HERE, "sbin", "subrosa-release-ghrelease")
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
SECRET = "GH_TOKEN=ghp_wrappertest_secret_value\nTG_TOKEN=123:tg_secret\nTG_CHAT=-1001\n"


class FakeGitHub(http.server.BaseHTTPRequestHandler):
    uploads = {}

    def log_message(self, *a):
        pass

    def _send(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def _body(self):
        return self.rfile.read(int(self.headers.get("Content-Length") or 0))

    def do_GET(self):
        self._send(404, {"message": "Not Found"})

    def do_POST(self):
        body = self._body()
        if "/assets?name=" in self.path:
            name = self.path.split("name=", 1)[1]
            FakeGitHub.uploads[name] = body
            return self._send(201, {"name": name, "browser_download_url": "http://127.0.0.1/dl/" + name})
        return self._send(201, {"id": 1, "assets": [], "html_url": "http://127.0.0.1/rel/1", "body": ""})

    def do_PATCH(self):
        self._body()
        self._send(200, {"id": 1})


class GhReleaseWrapper(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeGitHub)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        api = "http://127.0.0.1:%d" % self.srv.server_address[1]
        FakeGitHub.uploads = {}
        self.conf, self.posters = os.path.join(self.d, "etc") + "/", os.path.join(self.d, "posters")
        os.makedirs(self.conf)
        os.makedirs(self.posters)
        with open(self.conf + "paths.conf", "w") as f:
            f.write("SANDBOX=1\nGH_API=%s\nGH_UPLOADS=%s\nGH_REPO=owner/repo\nPOSTERS_DIR=%s\n" % (api, api, self.posters))
        with open(self.conf + "env", "w") as f:
            f.write(SECRET)
        # the wrapper reads its fixed root-owned paths; point them at the temp folder
        src = open(WRAPPER).read()
        self.assertIn('"/etc/subrosa-release/paths.conf"', src)
        self.w = os.path.join(self.d, "ghrelease")
        with open(self.w, "w") as f:
            f.write(src.replace("/etc/subrosa-release/", self.conf))

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        shutil.rmtree(self.d, ignore_errors=True)

    def run_wrapper(self):
        req = {"tag": "update-01", "target": "a" * 40, "title": "Update 1: t", "body": "notes",
               "posters": ["update-01.png", "update-01-wide.png"]}
        return subprocess.run([sys.executable, "-I", self.w], input=json.dumps(req), capture_output=True, text=True, timeout=60)

    def leaked(self):
        return [n for n, b in FakeGitHub.uploads.items() if b"secret" in b]

    def test_control_real_pngs_are_uploaded(self):
        for n in ("update-01.png", "update-01-wide.png"):
            with open(os.path.join(self.posters, n), "wb") as f:
                f.write(PNG)
        p = self.run_wrapper()
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(sorted(FakeGitHub.uploads), ["update-01-wide.png", "update-01.png"])

    def test_symlinked_poster_to_root_env_is_refused(self):
        os.symlink(self.conf + "env", os.path.join(self.posters, "update-01.png"))
        with open(os.path.join(self.posters, "update-01-wide.png"), "wb") as f:
            f.write(PNG)
        p = self.run_wrapper()
        self.assertEqual(self.leaked(), [], "the root-only env file was uploaded as a public release asset")
        self.assertNotEqual(p.returncode, 0)
        self.assertNotIn("update-01.png", FakeGitHub.uploads)

    def test_non_png_poster_is_refused(self):
        with open(os.path.join(self.posters, "update-01.png"), "w") as f:
            f.write(SECRET)  # a plain file that is not a PNG (for example a hard link or a copy)
        p = self.run_wrapper()
        self.assertEqual(self.leaked(), [])
        self.assertNotEqual(p.returncode, 0)


VTOKEN = "vercelTestSecretToken0123456789"


class FakeVercel(http.server.BaseHTTPRequestHandler):
    deployments, seen, code = [], [], 200

    def log_message(self, *a):
        pass

    def do_GET(self):
        FakeVercel.seen.append((self.path, self.headers.get("Authorization")))
        if FakeVercel.code != 200:
            b = json.dumps({"error": {"message": "forbidden for token " + VTOKEN}}).encode()  # bodies may echo details
        elif self.path.startswith("/v9/projects/"):
            b = json.dumps({"name": "subrosa-site", "id": "prj_x"}).encode()
        else:
            b = json.dumps({"deployments": FakeVercel.deployments}).encode()
        self.send_response(FakeVercel.code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)


class VercelWrapper(unittest.TestCase):
    """subrosa-release-vercel <sha>: the state of the production deployment of exactly that sha, token never printed."""
    SHA = "c" * 40

    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeVercel)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        FakeVercel.deployments, FakeVercel.seen, FakeVercel.code = [], [], 200
        self.conf = os.path.join(self.d, "etc") + "/"
        os.makedirs(self.conf)
        with open(self.conf + "paths.conf", "w") as f:
            f.write("SANDBOX=1\nVERCEL_API=http://127.0.0.1:%d\nVERCEL_TEAM=team-slug\n" % self.srv.server_address[1])
        src = open(os.path.join(HERE, "sbin", "subrosa-release-vercel")).read()
        self.assertIn('"/etc/subrosa-release/vercel-token"', src)
        self.w = os.path.join(self.d, "vercel")
        with open(self.w, "w") as f:
            f.write(src.replace("/etc/subrosa-release/", self.conf))

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        shutil.rmtree(self.d, ignore_errors=True)

    def save_token(self):
        with open(self.conf + "vercel-token", "w") as f:
            f.write("VERCEL_TOKEN=%s\n" % VTOKEN)

    def run_w(self, *args):
        p = subprocess.run([sys.executable, "-I", self.w, *args], capture_output=True, text=True, timeout=60)
        self.assertNotIn(VTOKEN, p.stdout + p.stderr, "the Vercel token was printed")
        return p

    def test_no_token_exit_3(self):
        p = self.run_w(self.SHA)
        self.assertEqual(p.returncode, 3, p.stderr)
        self.assertEqual(p.stdout, "")
        self.assertEqual(FakeVercel.seen, [])

    def test_ready_for_exactly_that_sha(self):
        self.save_token()
        FakeVercel.deployments = [{"uid": "d1", "readyState": "READY", "created": 2, "meta": {"githubCommitSha": self.SHA}}]
        p = self.run_w(self.SHA)
        self.assertEqual((p.returncode, p.stdout.strip()), (0, "READY"), p.stderr)
        path, auth = FakeVercel.seen[0]
        self.assertEqual(auth, "Bearer " + VTOKEN)
        for q in ("sha=" + self.SHA, "target=production", "projectId=subrosa-site", "slug=team-slug"):
            self.assertIn(q, path)

    def test_states_and_newest_wins(self):
        self.save_token()
        cases = [("QUEUED", "BUILDING"), ("INITIALIZING", "BUILDING"), ("BUILDING", "BUILDING"), ("CANCELED", "ERROR"), ("ERROR", "ERROR")]
        for raw, want in cases:
            FakeVercel.deployments = [{"readyState": raw, "created": 1}]
            self.assertEqual(self.run_w(self.SHA).stdout.strip(), want, raw)
        FakeVercel.deployments = [{"readyState": "ERROR", "created": 1}, {"readyState": "READY", "created": 5}]
        self.assertEqual(self.run_w(self.SHA).stdout.strip(), "READY")
        FakeVercel.deployments = [{"readyState": "READY", "created": 5, "meta": {"githubCommitSha": "d" * 40}}]
        self.assertEqual(self.run_w(self.SHA).stdout.strip(), "none")  # another commit's deployment never counts
        FakeVercel.deployments = []
        self.assertEqual(self.run_w(self.SHA).stdout.strip(), "none")

    def test_api_refusal_exit_4_token_not_echoed(self):
        self.save_token()
        FakeVercel.code = 403
        p = self.run_w(self.SHA)
        self.assertEqual(p.returncode, 4)
        self.assertIn("403", p.stderr)

    def test_bad_arguments_refused(self):
        self.save_token()
        for args in ([], ["c" * 39], ["C" * 40], [self.SHA, "x"], ["; id"]):
            self.assertEqual(self.run_w(*args).returncode, 2, args)
        self.assertEqual(FakeVercel.seen, [])

    def test_check_mode(self):
        self.save_token()
        p = self.run_w("--check")
        self.assertEqual((p.returncode, p.stdout.strip()), (0, "token ok: project subrosa-site"), p.stderr)

    def test_sandbox_refuses_the_real_api(self):
        self.save_token()
        with open(self.conf + "paths.conf", "w") as f:
            f.write("SANDBOX=1\nVERCEL_API=https://api.vercel.com\n")
        p = self.run_w(self.SHA)
        self.assertNotEqual(p.returncode, 0)
        self.assertEqual(p.stdout, "")


class OwnerTokenScript(unittest.TestCase):
    """app/hosting/owner/save-vercel-read-token.sh: hidden prompt on the server, root 0600 file, token never echoed."""

    def test_hidden_prompt_and_root_only_file(self):
        p = os.path.join(HERE, "..", "..", "hosting", "owner", "save-vercel-read-token.sh")
        src = open(p).read()
        self.assertEqual(subprocess.run(["/bin/bash", "-n", p]).returncode, 0)
        self.assertIn("read -rsp", src)
        self.assertIn("umask 077", src)
        self.assertIn("chmod 600", src)
        self.assertIn("/etc/subrosa-release/vercel-token", src)
        self.assertNotIn("set -x", src)
        for leak in ('echo "$V"', "echo $V", "curl", "logger"):
            self.assertNotIn(leak, src)
        # the value goes only to the file (printf is a bash builtin: never on a process command line)
        self.assertEqual(src.count('"$V"'), 2)  # the format check and the printf into the file


ANNOUNCER = os.path.join(HERE, "sbin", "subrosa-release-announce")


class FakeTelegram(http.server.BaseHTTPRequestHandler):
    photos, ok = [], True

    def log_message(self, *a):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        FakeTelegram.photos.append((self.path, body))
        b = json.dumps({"ok": FakeTelegram.ok, "description": "chat not found"}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)


class AnnounceWrapper(unittest.TestCase):
    """The release announcer (launch-visible gate: a Telegram poster announcer, not only the text notifier)."""

    def setUp(self):
        self.assertTrue(os.path.exists(ANNOUNCER), "no release announcer wrapper: sbin/subrosa-release-announce")
        self.d = tempfile.mkdtemp()
        self.srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeTelegram)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        FakeTelegram.photos, FakeTelegram.ok = [], True
        self.conf, self.posters = os.path.join(self.d, "etc") + "/", os.path.join(self.d, "posters")
        os.makedirs(self.conf)
        os.makedirs(self.posters)
        with open(self.conf + "paths.conf", "w") as f:
            f.write("SANDBOX=1\nTG_API=http://127.0.0.1:%d\nPOSTERS_DIR=%s\n" % (self.srv.server_address[1], self.posters))
        with open(self.conf + "env", "w") as f:
            f.write(SECRET)
        src = open(ANNOUNCER).read()
        self.assertIn('"/etc/subrosa-release/paths.conf"', src)
        self.w = os.path.join(self.d, "announce")
        with open(self.w, "w") as f:
            f.write(src.replace("/etc/subrosa-release/", self.conf))

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        shutil.rmtree(self.d, ignore_errors=True)

    def poster(self, name, data=PNG):
        with open(os.path.join(self.posters, name), "wb") as f:
            f.write(data)

    def run_w(self, tag="update-01"):
        req = {"tag": tag, "caption": "Update 1 of 72: t\n\nhttp://127.0.0.1/rel/1", "wide_caption": "For X: Update 1"}
        return subprocess.run([sys.executable, "-I", self.w], input=json.dumps(req), capture_output=True, text=True, timeout=60)

    def test_square_then_wide_poster_are_sent_with_captions(self):
        self.poster("update-01.png")
        self.poster("update-01-wide.png")
        p = self.run_w()
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(len(FakeTelegram.photos), 2)
        self.assertTrue(FakeTelegram.photos[0][0].endswith("/sendPhoto"))
        self.assertIn(b'filename="update-01.png"', FakeTelegram.photos[0][1])
        self.assertIn(b"http://127.0.0.1/rel/1", FakeTelegram.photos[0][1])
        self.assertIn(b'filename="update-01-wide.png"', FakeTelegram.photos[1][1])
        self.assertIn(b"-1001", FakeTelegram.photos[0][1])

    def test_square_only_when_no_wide_poster(self):
        self.poster("update-01.png")
        self.assertEqual(self.run_w().returncode, 0)
        self.assertEqual(len(FakeTelegram.photos), 1)

    def test_missing_square_poster_fails_and_sends_nothing(self):
        p = self.run_w()
        self.assertNotEqual(p.returncode, 0)
        self.assertEqual(FakeTelegram.photos, [])

    def test_symlinked_poster_to_root_env_is_refused(self):
        os.symlink(self.conf + "env", os.path.join(self.posters, "update-01.png"))
        p = self.run_w()
        self.assertNotEqual(p.returncode, 0)
        self.assertFalse(any(b"secret" in b for _, b in FakeTelegram.photos))

    def test_non_png_poster_is_refused(self):
        self.poster("update-01.png", SECRET.encode())
        self.assertNotEqual(self.run_w().returncode, 0)
        self.assertEqual(FakeTelegram.photos, [])

    def test_bad_tag_is_refused(self):
        self.poster("update-01.png")
        self.assertNotEqual(self.run_w("../env").returncode, 0)
        self.assertEqual(FakeTelegram.photos, [])

    def test_telegram_refusal_is_a_failure_and_never_prints_the_token(self):
        self.poster("update-01.png")
        FakeTelegram.ok = False
        p = self.run_w()
        self.assertNotEqual(p.returncode, 0)
        self.assertNotIn("tg_secret", p.stdout + p.stderr)

    def test_sandbox_refuses_the_real_telegram_api(self):
        with open(self.conf + "paths.conf", "w") as f:
            f.write("SANDBOX=1\nTG_API=https://api.telegram.org\nPOSTERS_DIR=%s\n" % self.posters)
        self.poster("update-01.png")
        p = self.run_w()
        self.assertNotEqual(p.returncode, 0)
        self.assertIn("sandbox", p.stderr)

    # Telegram set (crypto-telegram-ops: Telegram posters carry no update number; GitHub Release posters keep it)
    def tg_poster(self, name, data=PNG):
        os.makedirs(os.path.join(self.posters, "telegram"), exist_ok=True)
        with open(os.path.join(self.posters, "telegram", name), "wb") as f:
            f.write(data)

    def test_telegram_set_is_sent_instead_of_the_numbered_one(self):
        self.poster("update-01.png", PNG + b"numbered-square")
        self.poster("update-01-wide.png", PNG + b"numbered-wide")
        self.tg_poster("update-01.png", PNG + b"telegram-square")
        self.tg_poster("update-01-wide.png", PNG + b"telegram-wide")
        p = self.run_w()
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn("poster set: telegram", p.stdout)
        self.assertEqual(len(FakeTelegram.photos), 2)
        self.assertIn(b"telegram-square", FakeTelegram.photos[0][1])
        self.assertIn(b'filename="update-01.png"', FakeTelegram.photos[0][1])
        self.assertIn(b"http://127.0.0.1/rel/1", FakeTelegram.photos[0][1])
        self.assertIn(b"telegram-wide", FakeTelegram.photos[1][1])
        self.assertFalse(any(b"numbered" in b for _, b in FakeTelegram.photos))

    def test_numbered_set_is_used_and_named_when_no_telegram_poster_is_staged(self):
        self.poster("update-01.png", PNG + b"numbered-square")
        self.tg_poster("update-02.png", PNG + b"telegram-other")  # a Telegram set exists, but not for this tag
        p = self.run_w()
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn("poster set: numbered", p.stdout)
        self.assertEqual(len(FakeTelegram.photos), 1)
        self.assertIn(b"numbered-square", FakeTelegram.photos[0][1])

    def test_telegram_square_never_gets_a_numbered_wide_mixed_in(self):
        self.poster("update-01.png", PNG + b"numbered-square")
        self.poster("update-01-wide.png", PNG + b"numbered-wide")
        self.tg_poster("update-01.png", PNG + b"telegram-square")
        p = self.run_w()
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(len(FakeTelegram.photos), 1)
        self.assertIn(b"telegram-square", FakeTelegram.photos[0][1])

    def test_bonus_tag_uses_the_telegram_set(self):
        self.poster("bonus-01.png", PNG + b"numbered-square")
        self.tg_poster("bonus-01.png", PNG + b"telegram-square")
        p = self.run_w("bonus-01")
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn(b"telegram-square", FakeTelegram.photos[0][1])

    def test_linked_telegram_folder_is_refused(self):
        # the release user owns POSTERS_DIR: a "telegram" link to the root-only folder must never be followed
        with open(self.conf + "update-01.png", "wb") as f:
            f.write(PNG + b"root-only-file")
        self.poster("update-01.png")
        os.symlink(self.conf.rstrip("/"), os.path.join(self.posters, "telegram"))
        p = self.run_w()
        self.assertNotEqual(p.returncode, 0)
        self.assertIn("link", p.stderr)
        self.assertEqual(FakeTelegram.photos, [])

    def test_linked_poster_inside_the_telegram_folder_is_refused(self):
        self.poster("update-01.png")
        os.makedirs(os.path.join(self.posters, "telegram"))
        os.symlink(self.conf + "env", os.path.join(self.posters, "telegram", "update-01.png"))
        p = self.run_w()
        self.assertNotEqual(p.returncode, 0)
        self.assertFalse(any(b"secret" in b for _, b in FakeTelegram.photos))

    def test_non_png_in_the_telegram_folder_is_refused(self):
        self.poster("update-01.png")
        self.tg_poster("update-01.png", SECRET.encode())
        self.assertNotEqual(self.run_w().returncode, 0)
        self.assertEqual(FakeTelegram.photos, [])

    def test_no_bot_token_is_a_dry_run_that_still_checks_the_posters(self):
        # the owner saves the bot token later (set-runner-tokens.sh): until then a dry run, nothing sent, exit 0
        with open(self.conf + "env", "w") as f:
            f.write("GH_TOKEN=ghp_wrappertest_secret_value\nTG_TOKEN=\nTG_CHAT=-1001\n")
        self.poster("update-01.png")
        self.poster("update-01-wide.png")
        p = self.run_w()
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn("dry run", p.stdout)
        self.assertIn("Update 1 of 72", p.stdout)
        self.assertEqual(FakeTelegram.photos, [])
        os.remove(os.path.join(self.posters, "update-01.png"))
        p = self.run_w()
        self.assertNotEqual(p.returncode, 0)
        self.assertIn("missing", p.stderr)


NOTIFIER = os.path.join(HERE, "sbin", "subrosa-release-notify")


class NotifyWrapper(unittest.TestCase):
    """The text notifier: sends with a token; without one (the owner adds it later) prints a dry run and exits 0, so the
    runner's outbox never piles up messages that would flood the group the day the token arrives."""

    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeTelegram)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        FakeTelegram.photos, FakeTelegram.ok = [], True
        self.conf = os.path.join(self.d, "etc") + "/"
        os.makedirs(self.conf)
        with open(self.conf + "paths.conf", "w") as f:
            f.write("SANDBOX=1\nTG_API=http://127.0.0.1:%d\n" % self.srv.server_address[1])
        src = open(NOTIFIER).read()
        self.assertIn('"/etc/subrosa-release/paths.conf"', src)
        self.w = os.path.join(self.d, "notify")
        with open(self.w, "w") as f:
            f.write(src.replace("/etc/subrosa-release/", self.conf))

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        shutil.rmtree(self.d, ignore_errors=True)

    def run_w(self, env_text, msg="HELD update 3 (U03) t: red"):
        with open(self.conf + "env", "w") as f:
            f.write(env_text)
        return subprocess.run([sys.executable, "-I", self.w], input=msg, capture_output=True, text=True, timeout=60)

    def test_sends_with_a_token(self):
        p = self.run_w(SECRET)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(len(FakeTelegram.photos), 1)
        self.assertIn("/sendMessage", FakeTelegram.photos[0][0])
        self.assertNotIn("tg_secret", p.stdout + p.stderr)

    def test_no_token_is_a_dry_run_exit_0(self):
        for env_text in ("", "GH_TOKEN=x\nTG_TOKEN=\nTG_CHAT=-1001\n"):
            p = self.run_w(env_text)
            self.assertEqual(p.returncode, 0, p.stderr)
            self.assertIn("dry run", p.stdout)
            self.assertIn("HELD update 3", p.stdout)
        self.assertEqual(FakeTelegram.photos, [])

    def test_token_without_chat_is_an_error(self):
        p = self.run_w("TG_TOKEN=123:tg_secret\n")
        self.assertNotEqual(p.returncode, 0)
        self.assertNotIn("tg_secret", p.stdout + p.stderr)
        self.assertEqual(FakeTelegram.photos, [])


GTOKEN = "ghp_" + "enclaveTEST" + "0" * 20
DIGEST = "sha256:" + "ab" * 32


class FakeActions(http.server.BaseHTTPRequestHandler):
    """The four GitHub Actions calls the enclave wrapper makes, plus the signed log URL GitHub redirects to."""
    seen, runs, logs, conclusion = [], [], {}, "success"

    def log_message(self, *a):
        pass

    def reply(self, code, obj=None, raw=None, loc=None):
        b = raw if raw is not None else (json.dumps(obj).encode() if obj is not None else b"")
        self.send_response(code)
        if loc:
            self.send_header("Location", loc)
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        FakeActions.seen.append(("POST", self.path, self.headers.get("Authorization"), json.loads(self.rfile.read(n) or b"{}")))
        self.reply(204)

    def do_GET(self):
        FakeActions.seen.append(("GET", self.path, self.headers.get("Authorization"), None))
        p = self.path
        if "/actions/workflows/enclave-image.yml/runs" in p:
            return self.reply(200, {"workflow_runs": FakeActions.runs})
        if p.startswith("/signed/"):
            return self.reply(200, raw=FakeActions.logs.get(p, b""))
        if "/actions/jobs/" in p and p.endswith("/logs"):
            jid = p.split("/")[-2]
            return self.reply(302, loc=f"http://127.0.0.1:{self.server.server_address[1]}/signed/{jid}")
        if p.endswith("/jobs"):
            return self.reply(200, {"jobs": [{"id": 7}, {"id": 8}]})
        if "/actions/runs/" in p:
            rid = int(p.rsplit("/", 1)[-1])
            r = next((x for x in FakeActions.runs if x["id"] == rid), None)
            return self.reply(200, dict(r, conclusion=FakeActions.conclusion)) if r else self.reply(404, {"message": "nope " + GTOKEN})
        self.reply(404, {"message": "unknown"})


class EnclaveWrapper(unittest.TestCase):
    """subrosa-release-enclave: dispatch, find the run by title, read exactly one digest from its logs; token never
    printed and never sent to the log download host."""
    SHA = "d" * 40

    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeActions)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        FakeActions.seen, FakeActions.conclusion = [], "success"
        FakeActions.runs = [{"id": 41, "display_title": "enclave-image " + "e" * 40, "status": "completed", "conclusion": "success", "created_at": "2026-12-01T21:01:00Z"},
                            {"id": 42, "display_title": "enclave-image " + self.SHA, "status": "in_progress", "conclusion": None, "created_at": "2026-12-01T21:02:00Z"}]
        FakeActions.logs = {"/signed/7": b"2026-12-01T21:05:00.1Z ##[group]Run echo \"enclave-image-digest=$DIGEST\"\n"
                                         b"2026-12-01T21:05:00.2Z enclave-image-digest=" + DIGEST.encode() + b"\n",
                            "/signed/8": b"2026-12-01T21:05:00.3Z nothing here\n"}
        self.conf = os.path.join(self.d, "etc") + "/"
        os.makedirs(self.conf)
        with open(self.conf + "paths.conf", "w") as f:
            f.write("SANDBOX=1\nGH_API=http://127.0.0.1:%d\nGH_REPO=pub/subrosa\n" % self.srv.server_address[1])
        with open(self.conf + "env", "w") as f:
            f.write("GH_TOKEN=%s\n" % GTOKEN)
        src = open(os.path.join(HERE, "sbin", "subrosa-release-enclave")).read()
        self.assertIn('"/etc/subrosa-release/env"', src)
        self.w = os.path.join(self.d, "enclave")
        with open(self.w, "w") as f:
            f.write(src.replace("/etc/subrosa-release/", self.conf))

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        shutil.rmtree(self.d, ignore_errors=True)

    def run_w(self, req, *args):
        p = subprocess.run([sys.executable, "-I", self.w, *args], input=json.dumps(req), capture_output=True, text=True, timeout=60)
        self.assertNotIn(GTOKEN, p.stdout + p.stderr, "the GitHub token was printed")
        return p

    def test_dispatch_main_with_the_sha(self):
        p = self.run_w({"action": "dispatch", "sha": self.SHA})
        self.assertEqual((p.returncode, p.stdout.strip()), (0, "dispatched"), p.stderr)
        m, path, auth, body = FakeActions.seen[-1]
        self.assertEqual((m, path), ("POST", "/repos/pub/subrosa/actions/workflows/enclave-image.yml/dispatches"))
        self.assertEqual(body, {"ref": "main", "inputs": {"ref": self.SHA}})
        self.assertEqual(auth, "Bearer " + GTOKEN)

    def test_run_by_title(self):
        p = self.run_w({"action": "run", "sha": self.SHA})
        self.assertEqual(json.loads(p.stdout)["id"], 42, p.stderr)
        p = self.run_w({"action": "run", "sha": "f" * 40})
        self.assertEqual(p.stdout.strip(), "none")

    def test_digest_from_logs_without_token_on_redirect(self):
        p = self.run_w({"action": "digest", "sha": self.SHA, "run": 42})
        self.assertEqual((p.returncode, p.stdout.strip()), (0, DIGEST), p.stderr)
        signed = [s for s in FakeActions.seen if s[1].startswith("/signed/")]
        self.assertEqual(len(signed), 2)
        self.assertTrue(all(s[2] is None for s in signed), "the token went to the log download URL")

    def test_digest_refused_for_wrong_run_failure_or_two_digests(self):
        self.assertEqual(self.run_w({"action": "digest", "sha": self.SHA, "run": 41}).returncode, 4)  # other sha's run
        FakeActions.conclusion = "failure"
        self.assertEqual(self.run_w({"action": "digest", "sha": self.SHA, "run": 42}).returncode, 4)
        FakeActions.conclusion = "success"
        FakeActions.logs["/signed/8"] = b"enclave-image-digest=sha256:" + b"cd" * 32 + b"\n"
        self.assertEqual(self.run_w({"action": "digest", "sha": self.SHA, "run": 42}).returncode, 4)

    def test_bad_requests_and_real_api_in_sandbox(self):
        self.assertEqual(self.run_w({"action": "delete", "sha": self.SHA}).returncode, 2)
        self.assertEqual(self.run_w({"action": "dispatch", "sha": "main"}).returncode, 2)
        self.assertNotEqual(self.run_w({"action": "dispatch", "sha": self.SHA}, "x").returncode, 0)
        self.assertFalse([s for s in FakeActions.seen if s[0] == "POST"], "a bad request reached GitHub")
        with open(self.conf + "paths.conf", "w") as f:
            f.write("SANDBOX=1\nGH_API=https://api.github.com\nGH_REPO=pub/subrosa\n")
        p = self.run_w({"action": "dispatch", "sha": self.SHA})
        self.assertNotEqual(p.returncode, 0)
        self.assertIn("sandbox", p.stderr)


if __name__ == "__main__":
    unittest.main()
