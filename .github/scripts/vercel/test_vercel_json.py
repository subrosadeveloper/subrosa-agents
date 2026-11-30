#!/usr/bin/env python3
"""Checks site/vercel.json and web/vercel.json.

Proved for each project:
  - pinned commands (web: Vercel's Bun with the frozen lockfile; site: npm ci --ignore-scripts);
  - web is retired: every path redirects to the site dashboard;
  - web sends X-Robots-Tag: noindex, nofollow on every path (pre-launch; it comes off at launch);
  - no ignoreCommand: every commit builds. Vercel compares with the last attempted deploy, so a skipped commit hid
    earlier changes for good (2026-11-28).
  python3 -I .github/scripts/vercel/test_vercel_json.py
"""
import json
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
FAILS = []
PASSES = 0


def check(cond, what):
    global PASSES
    if cond:
        PASSES += 1
        print(f"ok    {what}")
    else:
        FAILS.append(what)
        print(f"FAIL  {what}")


def load(rel):
    with open(os.path.join(ROOT, rel)) as f:
        return json.load(f)


def main():
    with open(os.path.join(ROOT, "web/package.json")) as f:
        bun = json.load(f)["packageManager"].split("@", 1)[1]
    web, site = load("web/vercel.json"), load("site/vercel.json")

    check(web.get("installCommand", "").startswith("bun install --frozen-lockfile"), "web: install uses Vercel's Bun with the frozen lockfile (npx is not on Vercel's Bun image: exit 127, 2026-11-28)")
    check(web.get("buildCommand", "") == "bun run build", "web: build runs bun run build")
    check(web.get("outputDirectory") == "dist", "web: output is dist")
    check(any(r.get("source") == "/" and r.get("destination") == "https://subrosa-agents.com/dashboard/" and r.get("permanent")
              for r in web.get("redirects", [])), "web: retired, the root / also redirects (/:path* misses it, 2026-11-29)")
    check(any(r.get("source") == "/:path*" and r.get("destination") == "https://subrosa-agents.com/dashboard/" and r.get("permanent")
              for r in web.get("redirects", [])) and not web.get("rewrites"),
          "web: retired, every path redirects to https://subrosa-agents.com/dashboard/ (owner 2026-11-29)")
    robots = [h for blk in web.get("headers", []) if blk.get("source") == "/(.*)" for h in blk.get("headers", [])
              if h.get("key") == "X-Robots-Tag"]
    check(len(robots) == 1 and robots[0].get("value") == "noindex, nofollow",
          "web: X-Robots-Tag noindex, nofollow on every path (pre-launch)")
    check(site.get("installCommand", "").startswith("npm ci --ignore-scripts"), "site: install is npm ci --ignore-scripts")

    # The glass workspace app (../web) ships inside the site build (owner 2026-11-30: the new dashboard replaces the
    # old one): merge-app.sh adds web/dist as out/app.html, and every app route is rewritten to it.
    app = "dashboard|connect|accounts|agents|mandate|fund|statements|status|exit"
    check("scripts/merge-app.sh" in site.get("buildCommand", "") and site.get("outputDirectory") == "out",
          "site: build merges the app into out/")
    check(any(r.get("source") == f"/({app})/" and r.get("destination") == "/app.html" for r in site.get("rewrites", [])),
          "site: the nine app routes rewrite to /app.html")

    # No ignoreCommand (2026-11-28): Vercel's VERCEL_GIT_PREVIOUS_SHA is the last ATTEMPTED deploy, not the last
    # READY one, so one skipped commit hid every earlier site change for good (e79115e was cancelled as "ignored
    # build step" by push, API and redeploy while site/ had changed since the last READY deploy df43921, and the
    # live /roadmap stayed old). Every commit builds; Hobby builds are cheap.
    for name, cfg in (("web", web), ("site", site)):
        check("ignoreCommand" not in cfg, f"{name}: no ignoreCommand, every commit builds (a skip hides earlier changes)")

    print(f"vercel.json: {PASSES} passed, {len(FAILS)} failed")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
