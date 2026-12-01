#!/usr/bin/env python3
"""D83: render-api-caddy.sh fills the api host Caddyfile from the CVM's gateway URLs.
  python3 -I app/hosting/test_render_api_caddy.py      (also runs under python3 -m pytest)
The rendered file routes the statements paths and the enclave api paths to their gateway (https, gateway host as SNI
and Host header), keeps the relayer and region on the box, and still answers 404 for everything else. A record whose
URLs are not https://<app_id>-<port>.<gateway> (wrong port, http, a path, Caddy tokens) renders nothing."""
import fnmatch
import json
import os
import re
import subprocess
import tempfile
import unittest

HOSTING = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HOSTING, "render-api-caddy.sh")
TEMPLATE = os.path.join(HOSTING, "api.Caddyfile")
S_HOST = "0a1b2c3d-8790.dstack-stub.example"
E_HOST = "0a1b2c3d-8787.dstack-stub.example"
GOOD = {"chainId": 99901, "url": f"https://{E_HOST}", "enclaveUrl": f"https://{E_HOST}",
        "statementsUrl": f"https://{S_HOST}/", "composeHash": "c0ffee"}


def slurp(p):
    with open(p) as f:
        return f.read()


def render(rec, out_name="api.Caddyfile"):
    d = tempfile.mkdtemp(prefix="render-caddy-")
    p = os.path.join(d, "99901.enclave.json")
    with open(p, "w") as f:
        f.write(rec if isinstance(rec, str) else json.dumps(rec))
    out = os.path.join(d, "out", out_name)
    r = subprocess.run(["/bin/bash", SCRIPT, p, out], capture_output=True, text=True,
                       env={"PATH": "/usr/bin:/bin:/opt/homebrew/bin", "LC_ALL": "C"})
    body = slurp(out) if os.path.exists(out) else None
    return r, body


def render_with(template_text, rec=GOOD):
    """render() against a modified copy of the template (SUBROSA_API_CADDY_TEMPLATE)."""
    d = tempfile.mkdtemp(prefix="render-caddy-")
    t = os.path.join(d, "api.Caddyfile")
    with open(t, "w") as f:
        f.write(template_text)
    p = os.path.join(d, "99901.enclave.json")
    with open(p, "w") as f:
        json.dump(rec, f)
    out = os.path.join(d, "out", "api.Caddyfile")
    r = subprocess.run(["/bin/bash", SCRIPT, p, out], capture_output=True, text=True,
                       env={"PATH": "/usr/bin:/bin:/opt/homebrew/bin", "LC_ALL": "C", "SUBROSA_API_CADDY_TEMPLATE": t})
    return r, (slurp(out) if os.path.exists(out) else None)


EDGE_SET = "\t\t\timport /etc/caddy/subrosa-edge.caddy\n"  # D84: the root:caddy 640 file make-edge-secret.sh writes
EDGE_DROP = "\t\t\theader_up -x-subrosa-edge\n"


def site_block(text):
    """The api.subrosa-agents.com { ... } block: its route's matchers and proxies, in order."""
    start = text.index("api.subrosa-agents.com {")
    route = text[text.index("route {", start):]
    matchers = {m.group(1): m.group(2).split() for m in re.finditer(r"^\t\t@(\w+) path ([^\n#]+)$", route, re.M)}
    proxies = []  # (matcher, upstream, body)
    for m in re.finditer(r"^\t\treverse_proxy @(\w+) (\S+) \{\n(.*?)^\t\t\}$", route, re.M | re.S):
        proxies.append((m.group(1), m.group(2), m.group(3)))
    tail = route[route.rindex("reverse_proxy"):]
    return matchers, proxies, tail


def route_of(text, path):
    """Caddy runs a `route` in order: the first reverse_proxy whose matcher matches ends it; else `respond 404`."""
    matchers, proxies, tail = site_block(text)
    for name, upstream, _ in proxies:
        if any(fnmatch.fnmatchcase(path, p) for p in matchers[name]):
            return upstream
    assert re.search(r"^\t\trespond 404$", tail, re.M), "no final respond 404 after the proxies"
    return 404


class RenderApiCaddy(unittest.TestCase):
    def test_routes_each_path_to_its_upstream_and_404s_the_rest(self):
        r, body = render(GOOD)
        self.assertEqual(r.returncode, 0, r.stderr)
        want = {
            "/v1/relay": "127.0.0.1:8788", "/v1/relay/exit": "127.0.0.1:8788", "/v1/health": "127.0.0.1:8788",
            "/v1/epochs/latest": f"https://{S_HOST}:443", "/v1/epochs/12/bundle": f"https://{S_HOST}:443",
            "/v1/weekly/epochs/latest": f"https://{S_HOST}:443", "/v1/weekly/epochs/3/bundle": f"https://{S_HOST}:443",
            "/v1/holders": f"https://{S_HOST}:443",
            "/v1/masters/0xabc/status": f"https://{E_HOST}:443", "/v1/masters/0xabc/agents": f"https://{E_HOST}:443",
            "/v1/links/redeem": f"https://{E_HOST}:443", "/v1/links/l1/status": f"https://{E_HOST}:443",
            "/v1/region": "127.0.0.1:8789",
            "/": 404, "/metrics": 404, "/v1/admin/kill": 404, "/v1/holders/x": 404, "/v1/masters": 404,
            "/v1/links": 404, "/v1/epochs": 404, "/v1/weekly": 404, "/v1/regions": 404, "/v1/statements": 404,
        }
        for path, up in want.items():
            self.assertEqual(route_of(body, path), up, path)

    def test_gateway_upstreams_use_tls_with_the_gateway_host_as_sni_and_host(self):
        _, body = render(GOOD)
        _, proxies, _ = site_block(body)
        by = {name: (up, blk) for name, up, blk in proxies}
        for name, host in (("statements", S_HOST), ("enclave", E_HOST)):
            up, blk = by[name]
            self.assertEqual(up, f"https://{host}:443")
            self.assertIn(f"\t\t\theader_up Host {host}\n", blk)
            self.assertRegex(blk, r"transport http \{\n\t\t\t\ttls_server_name " + re.escape(host) + r"\n\t\t\t\}")
            self.assertIn("header_up X-Forwarded-For {http.request.header.CF-Connecting-IP}", blk)
            self.assertIn("header_up -CF-Connecting-IP", blk)
            self.assertIn("header_down -Server", blk)
        self.assertIn("header_up -CF-IPCountry", by["statements"][1])
        self.assertNotIn("-CF-IPCountry", by["enclave"][1], "the enclave region gate needs the country header")
        for name in ("relayer", "region"):
            self.assertTrue(by[name][0].startswith("127.0.0.1:"), name)
        self.assertNotIn("127.0.0.1:8790", body)
        self.assertNotIn("127.0.0.1:8787", body)
        self.assertNotIn("@@", body)
        self.assertTrue(body.startswith("# RENDERED by app/hosting/render-api-caddy.sh"))
        self.assertNotIn("TEMPLATE", body)

    def test_edge_secret_header_reaches_the_cvm_upstreams_only(self):
        """D84: the box Caddy vouches for CF-IPCountry and X-Forwarded-For with x-subrosa-edge, imported from the
        root:caddy file /etc/caddy/subrosa-edge.caddy (re-read on every reload, so no restart); the box upstreams drop
        a client-sent copy; no secret value and no env placeholder is ever written into the file."""
        r, body = render(GOOD)
        self.assertEqual(r.returncode, 0, r.stderr)
        _, proxies, _ = site_block(body)
        by = {name: blk for name, _, blk in proxies}
        for name in ("statements", "enclave"):
            self.assertEqual(by[name].count(EDGE_SET), 1, name)
            self.assertNotIn(EDGE_DROP, by[name], name)
        for name in ("relayer", "region"):
            self.assertNotIn(EDGE_SET, by[name], name)
            self.assertEqual(by[name].count(EDGE_DROP), 1, name)
        code = [l for l in body.splitlines() if not l.lstrip().startswith("#")]
        self.assertEqual(sum("x-subrosa-edge" in l for l in code), 2)  # the two drops; the value comes from the import
        self.assertEqual(sum("subrosa-edge.caddy" in l for l in code), 2)
        self.assertEqual(body.count(EDGE_SET), 2)
        self.assertNotIn("{env.", body)
        self.assertNotIn("SUBROSA_EDGE_SECRET", body)
        self.assertIn("x-subrosa-edge", r.stdout)

    def test_a_template_that_misplaces_the_edge_header_renders_nothing(self):
        t = slurp(TEMPLATE)
        e_host = "\t\t\theader_up Host @@ENCLAVE_HOST@@\n"
        relayer = "\t\treverse_proxy @relayer 127.0.0.1:8788 {\n"
        xff = "\t\t\theader_up X-Forwarded-For {http.request.header.CF-Connecting-IP}\n"
        hexv = "0123456789abcdef" * 4
        bad = {
            "missing on enclave": t.replace(e_host + xff + EDGE_SET, e_host + xff, 1),
            "sent to the relayer": t.replace(relayer, relayer + EDGE_SET, 1),
            "not dropped on region": t.replace("\t\treverse_proxy @region 127.0.0.1:8789 {\n" + xff + EDGE_DROP,
                                               "\t\treverse_proxy @region 127.0.0.1:8789 {\n" + xff, 1),
            "a literal secret": t.replace(EDGE_SET, '\t\t\theader_up x-subrosa-edge "%s"\n' % hexv, 1),
            "a literal secret, unquoted": t.replace(EDGE_SET, "\t\t\theader_up x-subrosa-edge s3cr3t-literal\n", 1),
            "the env placeholder": t.replace(EDGE_SET, "\t\t\theader_up x-subrosa-edge {env.SUBROSA_EDGE_SECRET}\n", 1),
            "a hex literal elsewhere": t.replace(relayer, relayer + "\t\t\theader_up X-Note %s\n" % hexv, 1),
            "imported at the top level": t.replace("api.subrosa-agents.com {", "import /etc/caddy/subrosa-edge.caddy\napi.subrosa-agents.com {", 1),
            "imported from another path": t.replace(EDGE_SET, "\t\t\timport /tmp/subrosa-edge.caddy\n", 1),
        }
        for name, text in bad.items():
            self.assertNotEqual(text, t, f"{name}: the fixture did not change the template")
            r, body = render_with(text)
            self.assertNotEqual(r.returncode, 0, name)
            self.assertIn("x-subrosa-edge", r.stderr, name)
            self.assertIsNone(body, f"{name}: a file was rendered")
        r, body = render_with(t)
        self.assertEqual(r.returncode, 0, r.stderr)

    def test_cloudflare_gate_and_http_redirect_kept(self):
        _, body = render(GOOD)
        self.assertEqual(body.count("abort @not_cloudflare"), 2)
        self.assertIn("redir https://{host}{uri} 308", body)
        self.assertIn("max_size 128KB", body)

    def test_the_template_is_not_installable_as_is(self):
        t = slurp(TEMPLATE)
        for f in ("@@STATEMENTS_HOSTPORT@@", "@@STATEMENTS_HOST@@", "@@ENCLAVE_HOSTPORT@@", "@@ENCLAVE_HOST@@"):
            self.assertIn(f, t)

    def test_an_explicit_gateway_port_is_kept(self):
        rec = dict(GOOD, statementsUrl=f"https://{S_HOST}:8443", enclaveUrl=f"https://{E_HOST}:8443")
        r, body = render(rec)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(route_of(body, "/v1/holders"), f"https://{S_HOST}:8443")
        self.assertIn(f"tls_server_name {S_HOST}\n", body)

    def test_bad_records_render_nothing(self):
        bad = {
            "swapped": dict(GOOD, statementsUrl=f"https://{E_HOST}", enclaveUrl=f"https://{S_HOST}"),
            "http": dict(GOOD, statementsUrl=f"http://{S_HOST}"),
            "path": dict(GOOD, enclaveUrl=f"https://{E_HOST}/v1"),
            "token": dict(GOOD, statementsUrl=f"https://{S_HOST} {{"),
            "newline": dict(GOOD, statementsUrl=f"https://{S_HOST}\nrespond 200"),
            "upper": dict(GOOD, statementsUrl=f"https://{S_HOST.upper()}"),
            "missing": {k: v for k, v in GOOD.items() if k != "statementsUrl"},
            "number": dict(GOOD, enclaveUrl=8787),
            "notjson": "{not json",
        }
        for name, rec in bad.items():
            r, body = render(rec)
            self.assertNotEqual(r.returncode, 0, name)
            self.assertIn("STOP:", r.stderr, name)
            self.assertIsNone(body, f"{name}: a file was rendered")

    def test_no_record_renders_nothing(self):
        d = tempfile.mkdtemp(prefix="render-caddy-")
        out = os.path.join(d, "api.Caddyfile")
        r = subprocess.run(["/bin/bash", SCRIPT, os.path.join(d, "absent.json"), out], capture_output=True, text=True)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("no enclave record", r.stderr)
        self.assertFalse(os.path.exists(out))

    def test_never_overwrites_the_template(self):
        d = tempfile.mkdtemp(prefix="render-caddy-")
        p = os.path.join(d, "rec.json")
        with open(p, "w") as f:
            json.dump(GOOD, f)
        before = slurp(TEMPLATE)
        r = subprocess.run(["/bin/bash", SCRIPT, p, TEMPLATE], capture_output=True, text=True)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("overwrite the template", r.stderr)
        self.assertEqual(slurp(TEMPLATE), before)


if __name__ == "__main__":
    unittest.main()
