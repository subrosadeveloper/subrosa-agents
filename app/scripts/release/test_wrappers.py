#!/usr/bin/env python3
"""Tests for the root wrappers subrosa-release-ghrelease and subrosa-release-vercel and the owner Vercel token script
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


if __name__ == "__main__":
    unittest.main()
