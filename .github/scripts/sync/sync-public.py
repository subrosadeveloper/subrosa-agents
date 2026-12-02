#!/usr/bin/env python3
"""Copy the private repo's history into a LOCAL public mirror, one signed public commit per private commit.

What it does, per new private commit on the branch (first-parent, oldest first, only those since the last sync):
  - drops every path the manifest excludes (private notes, audit PoCs, env files),
  - scans every file of the resulting tree, every path name and the commit message for forbidden words,
  - applies the owner's literal scrub rules (optional), then refuses the whole run if any forbidden word is left,
  - writes one commit with the same tree, message and author date, author and committer = the project identity,
    signed (SSH) with the project's own key.
Nothing is written to the mirror or the state file until every new commit has passed. The run then fast-forwards the
mirror's branch and records the last synced private and public shas in the state file.

It NEVER pushes and NEVER adds a remote. It ends by printing the one push command the owner runs.

Forbidden words (case-insensitive, whole words):
  - AI tool names and AI credit lines (built in). Paths in the manifest "aiNamesAllowedIn" are skipped for THIS group
    only (product code that integrates a vendor API, this guard's own files); messages are never skipped.
  - personal words from SYNC_FORBIDDEN_FILE (one regex per line, # comments): names, handles, account names. Required.
  - derived from the private repo: every author/committer name and email in the synced history, the git user of
    the private checkout, the origin URL and its owner/repo slug.
  - absolute home paths (a slash that starts a path, then Users or home, then a user directory name).
  - the public-guard denylist next to the guard (manifest "guardDenylist"), except in the denylist file itself.

Usage (inside the private checkout):
  python3 .github/scripts/sync/sync-public.py [--dry-run]

Environment (no values are ever committed; the key file is passed to git and never opened by this script):
  SYNC_PUBLIC_NAME, SYNC_PUBLIC_EMAIL   project identity (required)
  SYNC_SIGNING_KEY                      path to the project's SSH signing key (.pub with the agent, or the key file)
  SYNC_MIRROR                           path of the local public mirror (a bare repo, created with git init if absent)
  SYNC_FORBIDDEN_FILE                   personal forbidden words (default: ../docs/sync/forbidden.txt beside the repo)
  SYNC_STATE                            state file (default: ../docs/sync/public-state.json beside the repo)
  SYNC_SCRUB_FILE                       optional JSON {"old text": "new text"} for messages and files
                                        (default: ../docs/sync/scrub.json if it exists)
  SYNC_MESSAGE_OVERRIDES                optional JSON {"<private sha>": "<public message>"} (owner only)
  SYNC_BRANCH                           private branch to copy (default: main)
  SYNC_PUBLIC_URL                       shown in the final push command (default: a placeholder)
  SYNC_MANIFEST                         manifest path (default: public-manifest.json next to this script)
  SYNC_CHANGELOG                        optional JSON list of released updates, written by the release runner:
                                        [{"slot": N, "title": "...", "private": "<landed sha>", "date": "YYYY-MM-DD",
                                        "notes": "..."}]. Each entry adds "## Update N: <title>" (the GitHub Release
                                        title) to the public CHANGELOG.md, newest first, IN the public commit that
                                        copies its private sha, and in every later public tree. Entries whose sha is
                                        not on the branch yet are ignored. The text goes through every scan above.
"""
import fnmatch
import json
import os
import re
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
AI_WORDS = ["claude", "anthropic", "chatgpt", "openai", "codex", "copilot", "gemini", "co-authored-by",
            "generated with"]
# An absolute home path: a slash, Users or home, a slash and a user directory name, where the first slash starts a
# path (not preceded by a path or name character) or follows a ".." step. Caught: a file URL, a drive-letter path,
# a home-relative path that steps up with "..". Not caught: a relative folder named home inside a source tree
# such as a views folder called home under src. A ".." step into a folder named home is still refused (safe side).
HOME_PATH = r"(?:(?<![A-Za-z0-9._-])|(?<=\.\.))/(?:Users|home)/[^/\s]+"


def die(msg, code=1):
    sys.stderr.write("sync-public: " + msg + "\n")
    sys.exit(code)


def git(*args, cwd=None, inp=None, env=None, check=True):
    r = subprocess.run(["git", *args], cwd=cwd, input=inp, capture_output=True, text=True, env=env)
    if check and r.returncode != 0:
        die("git %s failed: %s" % (" ".join(args[:3]), r.stderr.strip()))
    return r.stdout


def words_re(words):
    """Whole-word, case-insensitive alternation of plain words or regex fragments."""
    parts = [w for w in words if w]
    if not parts:
        return None
    return re.compile(r"(?i)(?<![A-Za-z0-9_])(?:" + "|".join(parts) + r")(?![A-Za-z0-9_])")


def read_lines(path):
    with open(path) as f:
        return [l.strip() for l in f if l.strip() and not l.lstrip().startswith("#")]


CHANGELOG_FILE = "CHANGELOG.md"
# drawing data inside generated art: SVG path and polygon coordinates, base64 data URIs
ART_DATA = re.compile(r'(?<![A-Za-z0-9_-])(?:d|points)\s*=\s*(?:"[^"]*"|\'[^\']*\')|data:[A-Za-z0-9.+/-]+;base64,[A-Za-z0-9+/=]+')


def load_changelog(path):
    """The runner's released-update list, one entry per slot (the first wins), in release order."""
    if not path:
        return []
    path = os.path.expanduser(path)
    if not os.path.isfile(path):
        return []
    out, seen = [], set()
    for e in json.load(open(path)):
        if int(e["slot"]) in seen:
            continue
        seen.add(int(e["slot"]))
        out.append(e)
    return out


def render_changelog(base, entries):
    """The private CHANGELOG.md with one "## Update N: <title>" section per entry, newest first, put before the
    first "## " heading (after the title and intro). The GitHub Release title and the site's /roadmap parser use the
    same heading."""
    if not entries:
        return base
    block = ""
    for e in reversed(entries):
        notes = (e.get("notes") or "").strip()
        block += "## Update %d: %s\n\nReleased %s.\n\n%s" % (int(e["slot"]), e["title"].strip(), e.get("date", ""),
                                                               (notes + "\n\n") if notes else "")
    if not base.strip():
        return "# Changelog\n\n" + block
    m = re.search(r"^## ", base, re.M)
    if not m:
        return base.rstrip("\n") + "\n\n" + block
    return base[:m.start()] + block + base[m.start():]


def match_glob(path, globs):
    """Globs: "dir/**" (everything under dir), "**/name/**" (a directory named name at any depth),
    "**/pattern" (basename at any depth), anything else is matched against the whole path with fnmatch."""
    segs = path.split("/")
    for g in globs:
        if g.startswith("**/") and g.endswith("/**"):
            if any(fnmatch.fnmatchcase(s, g[3:-3]) for s in segs[:-1]):
                return True
        elif g.endswith("/**"):
            if path.startswith(g[:-2]):
                return True
        elif g.startswith("**/"):
            if fnmatch.fnmatchcase(segs[-1], g[3:]):
                return True
        elif fnmatch.fnmatchcase(path, g):
            return True
    return False


class Blobs:
    """Reads blob contents through one git cat-file --batch process; caches scan results by blob sha."""

    def __init__(self, cwd):
        self.p = subprocess.Popen(["git", "cat-file", "--batch"], cwd=cwd, stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE)

    def read(self, sha):
        self.p.stdin.write((sha + "\n").encode())
        self.p.stdin.flush()
        header = self.p.stdout.readline().split()
        size = int(header[2])
        data = self.p.stdout.read(size)
        self.p.stdout.read(1)
        return data

    def close(self):
        self.p.stdin.close()
        self.p.wait()


def main():
    dry = "--dry-run" in sys.argv[1:]
    unknown = [a for a in sys.argv[1:] if a != "--dry-run"]
    if unknown:
        die("unknown argument(s): %s (only --dry-run)" % " ".join(unknown), 2)

    top = git("rev-parse", "--show-toplevel").strip()
    side = os.path.join(os.path.dirname(top), "docs", "sync")
    env_ = os.environ
    name, email = env_.get("SYNC_PUBLIC_NAME", ""), env_.get("SYNC_PUBLIC_EMAIL", "")
    key = os.path.expanduser(env_.get("SYNC_SIGNING_KEY", ""))
    mirror = os.path.expanduser(env_.get("SYNC_MIRROR", ""))
    if not (name and email and key and mirror):
        die("set SYNC_PUBLIC_NAME, SYNC_PUBLIC_EMAIL, SYNC_SIGNING_KEY and SYNC_MIRROR", 2)
    if not os.path.exists(key):
        die("SYNC_SIGNING_KEY does not point to a file", 2)
    forbidden_file = os.path.expanduser(env_.get("SYNC_FORBIDDEN_FILE", os.path.join(side, "forbidden.txt")))
    if not os.path.isfile(forbidden_file):
        die("no forbidden-words file at SYNC_FORBIDDEN_FILE (%s): refusing to run without the personal-word check"
            % forbidden_file, 2)
    personal = read_lines(forbidden_file)
    if not personal:
        die("the forbidden-words file has no words: refusing to run without the personal-word check", 2)
    state_path = os.path.expanduser(env_.get("SYNC_STATE", os.path.join(side, "public-state.json")))
    scrub_path = os.path.expanduser(env_.get("SYNC_SCRUB_FILE", os.path.join(side, "scrub.json")))
    scrub = json.load(open(scrub_path)) if os.path.isfile(scrub_path) else {}
    ov_path = env_.get("SYNC_MESSAGE_OVERRIDES", "")
    overrides = json.load(open(os.path.expanduser(ov_path))) if ov_path and os.path.isfile(os.path.expanduser(ov_path)) else {}
    branch = env_.get("SYNC_BRANCH", "main")
    manifest = json.load(open(os.path.expanduser(env_.get("SYNC_MANIFEST", os.path.join(HERE, "public-manifest.json")))))
    exclude = manifest.get("exclude", [])
    ai_allowed = manifest.get("aiNamesAllowedIn", [])
    art_paths = manifest.get("forbiddenSkipPaths", [])
    if not exclude:
        die("the manifest has no exclude list: refusing", 2)

    # Derived personal words: identities in the private history and the private checkout, the origin URL.
    private_tip = git("rev-parse", "--verify", branch + "^{commit}").strip()
    derived = set()
    for line in git("log", "--format=%an%x00%ae%x00%cn%x00%ce", private_tip).splitlines():
        derived.update(x for x in line.split("\x00") if x)
    for k in ("user.name", "user.email"):
        v = git("config", "--get", k, check=False).strip()
        if v:
            derived.add(v)
    origin = git("remote", "get-url", "origin", check=False).strip()
    if origin:
        derived.add(origin)
        m = re.search(r"[:/]([^/:]+)/([^/]+?)(?:\.git)?$", origin)
        if m:
            derived.update([m.group(1), m.group(1) + "/" + m.group(2)])
    derived -= {name, email}
    for w in (name, email):
        if words_re(personal + [re.escape(d) for d in derived] + AI_WORDS).search(w):
            die("the public identity itself contains a forbidden word", 2)

    guard = manifest.get("guardDenylist")
    guard_words = read_lines(os.path.join(top, guard)) if guard and os.path.isfile(os.path.join(top, guard)) else []
    groups = [  # (label, regex, paths skipped for this group)
        ("AI tool name", words_re([re.escape(w) for w in AI_WORDS]), ai_allowed),
        ("personal word", words_re(personal + [re.escape(d) for d in sorted(derived, key=len, reverse=True)]), []),
        ("home path", re.compile(HOME_PATH), []),
        ("private word", words_re(guard_words), [guard] if guard else []),
    ]

    def hits_in(text, path=None):
        out = []
        # generated art (manifest "forbiddenSkipPaths"): the word groups skip only the drawing data (SVG d= and
        # points= values, base64 data URIs), where random letters can form a listed word; the rest of the file,
        # its path name and the home-path check are scanned in full, so the check is never off
        art = path is not None and match_glob(path, art_paths)
        art_text = ART_DATA.sub(" ", text) if art else text
        for label, rx, skip in groups:
            if rx is None or (path is not None and match_glob(path, skip)):
                continue
            m = rx.search(text if label == "home path" else art_text)
            if m:
                out.append(label)
        return out

    def do_scrub(text):
        for old, new in scrub.items():
            text = text.replace(old, new)
        return text

    # State and mirror.
    state = json.load(open(state_path)) if os.path.isfile(state_path) else {}
    pending_path = state_path + ".pending.json"
    mirror_exists = os.path.isdir(os.path.join(mirror, ".git")) or os.path.isfile(os.path.join(mirror, "HEAD"))
    mirror_tip = ""
    if mirror_exists:
        mirror_tip = git("rev-parse", "--verify", "-q", "refs/heads/" + branch, cwd=mirror, check=False).strip()
    if mirror_tip != state.get("publicSha", ""):
        pend = json.load(open(pending_path)) if os.path.isfile(pending_path) else {}
        if pend and pend.get("publicSha") == mirror_tip and pend.get("basePublicSha", "") == state.get("publicSha", ""):
            if not dry:
                state = save_state(state_path, pend["privateSha"], mirror_tip, pend["mapping"])
            print("adopted the mirror tip from the last run's journal: %s" % mirror_tip[:12])
        else:
            die("mirror %s is at %s but the state says %s: someone committed there; stop"
                % (branch, mirror_tip[:12] or "(none)", state.get("publicSha", "")[:12] or "(none)"))

    base = state.get("privateSha")
    if base:
        r = subprocess.run(["git", "merge-base", "--is-ancestor", base, private_tip], capture_output=True)
        if r.returncode != 0:
            die("the last synced private commit %s is not an ancestor of %s: history was rewritten; stop"
                % (base[:12], branch))
    rng = (base + ".." + private_tip) if base else private_tip
    new = git("rev-list", "--reverse", "--first-parent", rng).split()
    changelog = load_changelog(env_.get("SYNC_CHANGELOG", ""))
    new_set = set(new)
    active = []  # entries already in the public tree before this run: their sha is on the branch and synced
    for e in changelog:
        if e["private"] not in new_set and subprocess.run(
                ["git", "merge-base", "--is-ancestor", e["private"], private_tip], capture_output=True).returncode == 0:
            active.append(e)
    if not new:
        print("nothing to sync: mirror %s = %s (private %s)" % (branch, (state.get("publicSha") or "")[:12],
                                                                (base or "")[:12]))
        print_push(mirror, branch)
        return

    # Pass 1: plan and check every new commit. Nothing is written in this pass.
    blobs = Blobs(top)
    blob_hits = {}
    problems = []
    plans = []
    prev_entries = None
    if state.get("publicSha"):
        prev_entries = git("ls-tree", "-r", "--full-tree", state["publicSha"], cwd=mirror)
    for c in new:
        meta = git("log", "-1", "--format=%T%x00%aD%x00%B", c).split("\x00", 2)
        tree, adate, msg = meta[0], meta[1], meta[2]
        if c in overrides and isinstance(overrides[c], str) and overrides[c].strip():
            msg = overrides[c]
        ai_any = words_re([re.escape(w) for w in AI_WORDS[:7]])
        kept_lines = [l for l in msg.splitlines()  # AI credit trailers are dropped; any other AI mention refuses
                      if not (re.match(r"(?i)^\s*co-authored-by:", l) and ai_any.search(l))
                      and not (re.search(r"(?i)generated with", l) and ai_any.search(l))]
        pub_msg = do_scrub("\n".join(kept_lines)).rstrip() + "\n"
        for h in hits_in(pub_msg):
            problems.append("%s message: %s (owner can set a public message in SYNC_MESSAGE_OVERRIDES)" % (c[:12], h))
        entries = []
        excluded = 0
        scrubbed = []
        for line in git("ls-tree", "-r", "-z", "--full-tree", tree).split("\x00"):
            if not line:
                continue
            info, path = line.split("\t", 1)
            mode, typ, sha = info.split()
            if match_glob(path, exclude):
                excluded += 1
                continue
            for h in hits_in(path):
                problems.append("%s path name %s: %s" % (c[:12], path, h))
            if typ == "blob":
                ck = (sha, path if any(match_glob(path, s) for _, _, s in groups if s) or match_glob(path, art_paths) else "")
                if ck not in blob_hits:
                    data = blobs.read(sha)
                    res = None
                    if b"\x00" not in data[:8000]:
                        text = data.decode("utf-8", "replace")
                        h = hits_in(text, path)
                        if h:
                            new_text = do_scrub(text)
                            left = hits_in(new_text, path)
                            res = ("scrub", new_text) if not left and new_text != text else ("refuse", left or h)
                    blob_hits[ck] = res
                res = blob_hits[ck]
                if res and res[0] == "refuse":
                    problems.append("%s file %s: %s" % (c[:12], path, ", ".join(res[1])))
                elif res:
                    scrubbed.append(path)
                    entries.append((mode, typ, None, path, res[1]))
                    continue
            entries.append((mode, typ, sha, path, None))
        active += [e for e in changelog if e["private"] == c]
        if active:
            i = next((k for k, x in enumerate(entries) if x[3] == CHANGELOG_FILE), None)
            mode, base_text = "100644", ""
            if i is not None:
                mode, _, bsha, _, btext = entries[i]
                base_text = btext if btext is not None else blobs.read(bsha).decode("utf-8", "replace")
            text = render_changelog(base_text, active)
            if hits_in(text, CHANGELOG_FILE):
                text = do_scrub(text)
                left = hits_in(text, CHANGELOG_FILE)
                if left:
                    problems.append("%s changelog entries: %s" % (c[:12], ", ".join(left)))
            entry = (mode, "blob", None, CHANGELOG_FILE, text)
            if i is None:
                entries.append(entry)
            else:
                entries[i] = entry
        plans.append({"c": c, "adate": adate, "msg": pub_msg, "entries": entries, "excluded": excluded,
                      "scrubbed": scrubbed})
    blobs.close()

    if problems:
        uniq = []
        for p in problems:
            if p not in uniq:
                uniq.append(p)
        sys.stderr.write("sync-public: refusing to publish; nothing was written. %d problem(s):\n" % len(uniq))
        for p in uniq[:50]:
            sys.stderr.write("  " + p + "\n")
        if len(uniq) > 50:
            sys.stderr.write("  ... and %d more\n" % (len(uniq) - 50))
        sys.exit(1)

    if dry:
        print("dry run: %d private commit(s) would be copied to %s (%s), nothing written" % (len(new), mirror, branch))
        for p in plans:
            extra = []
            if p["excluded"]:
                extra.append("%d private path(s) left out" % p["excluded"])
            if p["scrubbed"]:
                extra.append("scrubbed: " + ", ".join(p["scrubbed"][:5]))
            print("  would copy %s  %s%s" % (p["c"][:8], p["msg"].splitlines()[0][:70] if p["msg"].strip() else "",
                                             ("  [" + "; ".join(extra) + "]") if extra else ""))
        print("dry run: mirror, state and both repos unchanged")
        return

    # Pass 2: write blobs, trees and signed commits into the private object store, then fetch into the mirror.
    if not mirror_exists:
        os.makedirs(mirror, exist_ok=True)
        git("init", "-q", "--bare", "-b", branch, mirror)
    cenv = dict(os.environ, GIT_AUTHOR_NAME=name, GIT_AUTHOR_EMAIL=email, GIT_COMMITTER_NAME=name,
                GIT_COMMITTER_EMAIL=email)
    parent = state.get("publicSha", "")
    parent_tree = git("rev-parse", parent + "^{tree}", cwd=mirror).strip() if parent else ""
    mapping = []
    skipped = 0
    tmpdir = tempfile.mkdtemp(prefix="sync-public-")
    idx_env = dict(os.environ, GIT_INDEX_FILE=os.path.join(tmpdir, "index"))
    for p in plans:
        lines = []
        for mode, typ, sha, path, text in p["entries"]:
            if text is not None:
                sha = git("hash-object", "-w", "--stdin", inp=text).strip()
            lines.append("%s %s %s\t%s" % (mode, typ, sha, path))
        if os.path.exists(idx_env["GIT_INDEX_FILE"]):
            os.remove(idx_env["GIT_INDEX_FILE"])
        git("update-index", "--index-info", inp="\n".join(lines) + "\n" if lines else "", env=idx_env)
        tree = git("write-tree", env=idx_env).strip()
        if tree == parent_tree:
            skipped += 1
            print("  skip %s  (no public change)" % p["c"][:8])
            continue
        e = dict(cenv, GIT_AUTHOR_DATE=p["adate"], GIT_COMMITTER_DATE=p["adate"])
        args = ["-c", "gpg.format=ssh", "-c", "user.signingkey=" + key, "commit-tree", "-S", tree]
        if parent:
            args += ["-p", parent]
        parent = git(*args, inp=p["msg"], env=e).strip()
        raw = git("cat-file", "commit", parent)
        if "\ngpgsig " not in raw:
            die("commit for %s came out unsigned; stop (nothing written to the mirror)" % p["c"][:12])
        parent_tree = tree
        mapping.append([p["c"], parent])
        print("  %s -> %s  %s" % (p["c"][:8], parent[:8], p["msg"].splitlines()[0][:70] if p["msg"].strip() else ""))
    if os.path.exists(idx_env["GIT_INDEX_FILE"]):
        os.remove(idx_env["GIT_INDEX_FILE"])
    os.rmdir(tmpdir)

    if parent and parent != state.get("publicSha", ""):
        tmp_ref = "refs/sync-public/tip"
        with open(pending_path + ".tmp", "w") as f:
            json.dump({"basePublicSha": state.get("publicSha", ""), "privateSha": new[-1], "publicSha": parent,
                       "mapping": mapping}, f, indent=1)
        os.replace(pending_path + ".tmp", pending_path)
        git("update-ref", tmp_ref, parent)
        try:
            git("fetch", "-q", "--no-tags", top, "%s:refs/heads/%s" % (tmp_ref, branch), cwd=mirror)
        finally:
            git("update-ref", "-d", tmp_ref)
    save_state(state_path, new[-1], parent, mapping, state)
    print("synced %d private commit(s) into %d signed public commit(s) (%d skipped, no public change); mirror %s = %s"
          % (len(new), len(mapping), skipped, branch, (parent or "")[:12]))
    print_push(mirror, branch)


def save_state(state_path, private_sha, public_sha, mapping, state=None):
    state = dict(state or {})
    with open(state_path + ".map.jsonl", "a") as mf:
        for pv, pb in mapping:
            mf.write(json.dumps({"private": pv, "public": pb}) + "\n")
    state.update({"privateSha": private_sha, "publicSha": public_sha})
    d = os.path.dirname(os.path.abspath(state_path))
    os.makedirs(d, exist_ok=True)
    with open(state_path + ".tmp", "w") as f:
        json.dump(state, f, indent=1)
        f.flush()
        os.fsync(f.fileno())
    os.replace(state_path + ".tmp", state_path)
    if os.path.exists(state_path + ".pending.json"):
        os.remove(state_path + ".pending.json")
    return state


def print_push(mirror, branch):
    url = os.environ.get("SYNC_PUBLIC_URL") or "<public-repo-ssh-url>"
    print("owner, to publish (this script never pushes):")
    print("  git -C %s push %s %s:%s" % (mirror, url, branch, branch))


if __name__ == "__main__":
    main()
