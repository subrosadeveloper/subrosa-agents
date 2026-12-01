#!/usr/bin/env python3
"""Every public route the statements service mounts is proxied by the api.subrosa-agents.com Caddy block.
  python3 -I app/hosting/test_api_caddy.py      (also runs under python3 -m pytest)
Audit v2 2026-12-01 (AV2-L1): the block matched /v1/epochs/* only, so the Plus weekly attestation under /v1/weekly
answered Caddy's 404 and the web Statements page could never load a week. This test fails on that again."""
import fnmatch
import os
import re
import unittest

BACKEND = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def read(rel):
    with open(os.path.join(BACKEND, rel)) as f:
        return f.read()


class ApiCaddy(unittest.TestCase):
    def test_statements_routes_are_proxied(self):
        m = re.search(r"@statements\s+path\s+([^\n#]+)", read("app/hosting/api.Caddyfile"))
        self.assertIsNotNone(m, "no @statements matcher in api.Caddyfile")
        pats = m.group(1).split()
        bases = re.findall(r'mount\("([^"]+)"', read("app/src/statements/http.ts"))
        self.assertIn("/v1", bases)
        self.assertIn("/v1/weekly", bases)
        for b in bases:
            for p in (f"{b}/epochs/latest", f"{b}/epochs/1/bundle"):
                self.assertTrue(any(fnmatch.fnmatchcase(p, q) for q in pats), f"{p} is not proxied: answers 404")


if __name__ == "__main__":
    unittest.main()
