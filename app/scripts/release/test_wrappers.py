#!/usr/bin/env python3
"""Tests for the root wrapper subrosa-release-ghrelease (stdlib only, local fake GitHub API, no network):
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


if __name__ == "__main__":
    unittest.main()
