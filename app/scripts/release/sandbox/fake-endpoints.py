#!/usr/bin/env python3
"""Sandbox only: a fake GitHub Releases API + uploads + Telegram Bot API on 127.0.0.1:<port> (48800-48899).
State is in memory and dumped at GET /_ctl/dump. POST /_ctl/fail {"prefix": "/bot", "count": 3, "code": 500} makes the
next N matching requests fail. Requests must carry the sandbox tokens (wrong token = 401, like the real ones)."""
import json, re, sys, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
PORT, GH_TOKEN, TG_TOKEN = int(sys.argv[1]), sys.argv[2], sys.argv[3]
S = {"releases": [], "messages": [], "fails": [], "calls": 0, "failed": []}
L = threading.Lock()
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def reply(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(n) if n else b""
    def injected(self):
        for f in S["fails"]:
            if self.path.startswith(f["prefix"]) and f["count"] > 0:
                f["count"] -= 1; S["failed"].append(self.command + " " + self.path.split("?")[0]); return f["code"]
        return 0
    def handle_any(self):
        with L:
            S["calls"] += 1
            data = self.body()
            if self.path.startswith("/_ctl/"):
                if self.path == "/_ctl/fail": S["fails"].append(json.loads(data)); return self.reply(200, {"ok": True})
                if self.path == "/_ctl/dump": return self.reply(200, {k: v for k, v in S.items()})
                return self.reply(404, {})
            code = self.injected()
            if code: return self.reply(code, {"message": "injected failure", "ok": False})
            m = re.match(r"^/bot([^/]+)/sendMessage$", self.path)
            if m:
                if m.group(1) != TG_TOKEN: return self.reply(401, {"ok": False})
                j = json.loads(data); S["messages"].append(j["text"]); return self.reply(200, {"ok": True})
            if self.headers.get("Authorization") != f"Bearer {GH_TOKEN}": return self.reply(401, {"message": "Bad credentials"})
            m = re.match(r"^/repos/([^/]+/[^/]+)/releases(.*)$", self.path)
            if not m: return self.reply(404, {"message": "Not Found"})
            repo, rest = m.groups()
            t = re.match(r"^/tags/(.+)$", rest)
            if self.command == "GET" and t:
                r = next((r for r in S["releases"] if r["tag_name"] == t.group(1)), None)
                return self.reply(200, r) if r else self.reply(404, {"message": "Not Found"})
            if self.command == "POST" and rest == "":
                j = json.loads(data)
                if any(r["tag_name"] == j["tag_name"] for r in S["releases"]): return self.reply(422, {"message": "already_exists"})
                r = dict(j, id=len(S["releases"]) + 1, assets=[], html_url=f"http://127.0.0.1:{PORT}/{repo}/releases/tag/{j['tag_name']}")
                S["releases"].append(r); return self.reply(201, r)
            a = re.match(r"^/(\d+)/assets\?name=(.+)$", rest)
            if self.command == "POST" and a:
                r = S["releases"][int(a.group(1)) - 1]
                x = {"name": a.group(2), "size": len(data), "png": data[:8] == b"\x89PNG\r\n\x1a\n",
                     "browser_download_url": f"http://127.0.0.1:{PORT}/{repo}/releases/download/{r['tag_name']}/{a.group(2)}"}
                r["assets"].append(x); return self.reply(201, x)
            e = re.match(r"^/(\d+)$", rest)
            if self.command == "PATCH" and e:
                r = S["releases"][int(e.group(1)) - 1]; r.update(json.loads(data)); return self.reply(200, r)
            return self.reply(404, {"message": "Not Found"})
    do_GET = do_POST = do_PATCH = handle_any
ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
