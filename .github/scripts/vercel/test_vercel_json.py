#!/usr/bin/env python3
"""Checks site/vercel.json and web/vercel.json and runs each ignoreCommand in throwaway git repos.

Vercel runs ignoreCommand in the project's root directory: exit 1 means build, exit 0 means skip.
Proved for each project:
  - pinned commands (web: Vercel's Bun with the frozen lockfile; site: npm ci --ignore-scripts);
  - web sends X-Robots-Tag: noindex, nofollow on every path (pre-launch; it comes off at launch);
  - no change under the root or its extra paths: skip (exit 0);
  - a change under the root, or under each extra path: build (exit 1);
  - a shallow clone (git clone --depth 1) where the previous sha is missing: build (exit 1), never an error (128),
    both with VERCEL_GIT_PREVIOUS_SHA set and with it unset (HEAD^ missing).
  python3 -I .github/scripts/vercel/test_vercel_json.py
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile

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


def git(cwd, *args):
    env = dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1",
               GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid",
               GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.invalid")
    return subprocess.run(["git", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", *args],
                          cwd=cwd, env=env, check=True, capture_output=True, text=True).stdout.strip()


def write(repo, rel, text):
    p = os.path.join(repo, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "a") as f:
        f.write(text)


def commit(repo, rel, msg):
    write(repo, rel, msg + "\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", msg)
    return git(repo, "rev-parse", "HEAD")


def run_ignore(cmd, cwd, prev):
    env = {k: v for k, v in os.environ.items() if not k.startswith("VERCEL_")}
    env["GIT_CONFIG_GLOBAL"] = os.devnull
    if prev is not None:
        env["VERCEL_GIT_PREVIOUS_SHA"] = prev
    return subprocess.run(["sh", "-c", cmd], cwd=cwd, env=env, capture_output=True, text=True).returncode


def load(rel):
    with open(os.path.join(ROOT, rel)) as f:
        return json.load(f)


def prove_ignore(name, cmd, extras, tmp):
    """extras: paths outside the root dir, relative to the repo root (e.g. CHANGELOG.md, sdk)."""
    repo = os.path.join(tmp, name + "-full")
    os.makedirs(repo)
    git(repo, "init", "-q")
    base = commit(repo, f"{name}/a.txt", "root file")
    for e in extras:
        commit(repo, e if "." in os.path.basename(e) else f"{e}/x.txt", f"seed {e}")
    commit(repo, "elsewhere/z.txt", "seed elsewhere")
    prev = git(repo, "rev-parse", "HEAD")
    cwd = os.path.join(repo, name)

    commit(repo, "elsewhere/z.txt", "outside change")
    check(run_ignore(cmd, cwd, prev) == 0, f"{name}: change outside the root and extras skips (exit 0)")
    check(run_ignore(cmd, cwd, None) == 0, f"{name}: no VERCEL_GIT_PREVIOUS_SHA, HEAD^ outside-only change skips")

    p2 = git(repo, "rev-parse", "HEAD")
    commit(repo, f"{name}/a.txt", "root change")
    check(run_ignore(cmd, cwd, p2) == 1, f"{name}: change under the root builds (exit 1)")
    commit(repo, "elsewhere/z.txt", "later outside change")
    check(run_ignore(cmd, cwd, p2) == 1, f"{name}: root change two commits back still builds (compares with the last deploy)")

    for e in extras:
        p3 = git(repo, "rev-parse", "HEAD")
        commit(repo, e if "." in os.path.basename(e) else f"{e}/x.txt", f"change {e}")
        check(run_ignore(cmd, cwd, p3) == 1, f"{name}: change under ../{e} builds (exit 1)")

    shallow = os.path.join(tmp, name + "-shallow")
    subprocess.run(["git", "clone", "-q", "--depth", "1", "file://" + repo, shallow], check=True,
                   capture_output=True, env=dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull))
    scwd = os.path.join(shallow, name)
    check(git(shallow, "rev-list", "--count", "HEAD") == "1", f"{name}: shallow clone holds one commit")
    rc = run_ignore(cmd, scwd, base)
    check(rc == 1, f"{name}: shallow clone, previous sha missing, builds (exit {rc}, want 1, never 128)")
    rc = run_ignore(cmd, scwd, None)
    check(rc == 1, f"{name}: shallow clone, no previous sha and HEAD^ missing, builds (exit {rc})")
    rc = run_ignore(cmd, scwd, "0" * 40)
    check(rc == 1, f"{name}: unknown previous sha builds (exit {rc})")


def main():
    with open(os.path.join(ROOT, "web/package.json")) as f:
        bun = json.load(f)["packageManager"].split("@", 1)[1]
    web, site = load("web/vercel.json"), load("site/vercel.json")

    check(web.get("installCommand", "").startswith("bun install --frozen-lockfile"), "web: install uses Vercel's Bun with the frozen lockfile (npx is not on Vercel's Bun image: exit 127, 2026-11-28)")
    check(web.get("buildCommand", "") == "bun run build", "web: build runs bun run build")
    check(web.get("outputDirectory") == "dist", "web: output is dist")
    check(any(r.get("destination") == "/index.html" for r in web.get("rewrites", [])), "web: client routes rewrite to index.html")
    robots = [h for blk in web.get("headers", []) if blk.get("source") == "/(.*)" for h in blk.get("headers", [])
              if h.get("key") == "X-Robots-Tag"]
    check(len(robots) == 1 and robots[0].get("value") == "noindex, nofollow",
          "web: X-Robots-Tag noindex, nofollow on every path (pre-launch)")
    check(site.get("installCommand", "").startswith("npm ci --ignore-scripts"), "site: install is npm ci --ignore-scripts")

    for name, cfg, extras in (("web", web, ["sdk"]), ("site", site, ["CHANGELOG.md", "app/deployments"])):
        cmd = cfg.get("ignoreCommand", "")
        check("VERCEL_GIT_PREVIOUS_SHA" in cmd and 'git cat-file -e "$P^{commit}"' in cmd,
              f"{name}: ignoreCommand compares with the last deployed sha and checks it exists")
        for e in extras:
            check(f"../{e}" in cmd.split(), f"{name}: ignoreCommand watches ../{e}")
        tmp = tempfile.mkdtemp(prefix=f"vercel-ignore-{name}-")
        try:
            prove_ignore(name, cmd, extras, tmp)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    print(f"vercel.json: {PASSES} passed, {len(FAILS)} failed")
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
