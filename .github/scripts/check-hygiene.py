#!/usr/bin/env python3
"""Repository hygiene gate (CI). Fails with one line per problem:

  - dependencies: a committed bun.lock and a minimumReleaseAge guard in app/, sdk/ and web/; every dependency at an
    exact version (DEPS-1: no ^ or ~ range, in site/ too); postinstall installs are frozen (site/ is npm and has its own gate, check-site-deps.sh);
  - Solidity: deployable contracts in contracts/src use a fixed pragma (`pragma solidity 0.8.x;`); interfaces
    and shared libraries may keep a range;
  - CI: every `uses:` in .github/workflows is pinned to a full commit SHA, and every workflow sets `permissions:`;
    the enclave image workflow (D82) runs on workflow_dispatch only, holds `contents: read, packages: write` and no
    other permission, uses no secret but GITHUB_TOKEN and builds linux/amd64 only; no other workflow may write packages.
"""
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
EXACT = re.compile(r"^(\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?|file:.+|workspace:.+)$")
problems = []


def bad(msg):
    problems.append(msg)


# ---- dependencies
# DEPS-1: every dependency at an exact version (the version in the lockfile), never a ^ or ~ range.
for pkg_dir, strict in (("app", True), ("sdk", True), ("web", True)):
    d = ROOT / pkg_dir
    pkg = json.loads((d / "package.json").read_text())
    for section in ("dependencies", "devDependencies", "optionalDependencies"):
        for name, spec in pkg.get(section, {}).items():
            if (strict or name == "viem") and not EXACT.match(spec):
                bad(f"{pkg_dir}/package.json: {name} is '{spec}', pin an exact version")
    for script, cmd in pkg.get("scripts", {}).items():
        if script in ("postinstall", "preinstall", "install") and "bun install" in cmd and "--frozen-lockfile" not in cmd:
            bad(f"{pkg_dir}/package.json: {script} runs a non-frozen bun install")
    if not (d / "bun.lock").exists():
        bad(f"{pkg_dir}/bun.lock is missing (commit the lockfile)")
    bunfig = d / "bunfig.toml"
    if not bunfig.exists() or not re.search(r"^\s*minimumReleaseAge\s*=\s*[1-9]\d*", bunfig.read_text(), re.M):
        bad(f"{pkg_dir}/bunfig.toml: set [install] minimumReleaseAge")
# site/ is npm (its lockfile and install flags are gated by check-site-deps.sh); its package.json carries no range either
site = json.loads((ROOT / "site" / "package.json").read_text())
for section in ("dependencies", "devDependencies", "optionalDependencies"):
    for name, spec in site.get(section, {}).items():
        if not EXACT.match(spec):
            bad(f"site/package.json: {name} is '{spec}', pin an exact version")

# ---- fixed pragmas on deployable contracts
# Interfaces and libraries are compiled into other contracts.
RANGE_OK = ("contracts/src/interfaces/", "contracts/src/libraries/")
for sol in sorted((ROOT / "contracts" / "src").rglob("*.sol")):
    rel = sol.relative_to(ROOT).as_posix()
    if rel.startswith(RANGE_OK):
        continue
    m = re.search(r"^\s*pragma solidity ([^;]+);", sol.read_text(), re.M)
    if not m:
        bad(f"{rel}: no pragma")
    elif not re.fullmatch(r"0\.8\.\d+", m.group(1).strip()):
        bad(f"{rel}: floating pragma '{m.group(1).strip()}', use a fixed version")

# ---- GitHub Actions pinned by SHA, permissions set
for wf in sorted((ROOT / ".github" / "workflows").glob("*.y*ml")):
    text = wf.read_text()
    rel = wf.relative_to(ROOT).as_posix()
    if not re.search(r"^permissions:", text, re.M):
        bad(f"{rel}: no top-level permissions:")
    for line_no, line in enumerate(text.splitlines(), 1):
        m = re.match(r"\s*-?\s*uses:\s*([^\s#]+)", line)
        if m and not m.group(1).startswith("./") and not re.search(r"@[0-9a-f]{40}$", m.group(1)):
            bad(f"{rel}:{line_no}: action '{m.group(1)}' is not pinned to a commit SHA")

# ---- D82: the enclave image workflow is manual only, least privilege, amd64 only
IMAGE_WF = ROOT / ".github" / "workflows" / "enclave-image.yml"
if not IMAGE_WF.exists():
    bad(".github/workflows/enclave-image.yml: missing")
else:
    t = IMAGE_WF.read_text()
    on = re.search(r"^on:\n((?:[ \t]+.*\n|\n)*)", t, re.M)
    triggers = re.findall(r"^  ([a-z_]+):", on.group(1), re.M) if on else []
    if triggers != ["workflow_dispatch"]:
        bad(f"enclave-image.yml: triggers must be workflow_dispatch only, found {triggers or 'none'}")
    perm = re.search(r"^permissions:\n((?:  .*\n)+)", t, re.M)
    lines = sorted(l.strip() for l in perm.group(1).splitlines()) if perm else []
    if lines != ["contents: read", "packages: write"]:
        bad(f"enclave-image.yml: permissions must be exactly contents: read, packages: write, found {lines}")
    if re.search(r"^[ \t]+permissions:", t, re.M):
        bad("enclave-image.yml: no job-level permissions")
    if set(re.findall(r"secrets\.([A-Za-z0-9_]+)", t)) - {"GITHUB_TOKEN"}:
        bad("enclave-image.yml: a secret other than GITHUB_TOKEN")
    if re.findall(r"^[ \t]+platforms:[ \t]*(.+)$", t, re.M) != ["linux/amd64"]:
        bad("enclave-image.yml: must build platforms: linux/amd64 only")
for wf in sorted((ROOT / ".github" / "workflows").glob("*.y*ml")):
    if wf.name != "enclave-image.yml" and re.search(r"packages:\s*write", wf.read_text()):
        bad(f"{wf.relative_to(ROOT).as_posix()}: only enclave-image.yml may write packages")

for p in problems:
    print(f"FAIL {p}")
if problems:
    sys.exit(f"{len(problems)} hygiene problem(s)")
print("hygiene: dependencies pinned and frozen, pragmas fixed, actions pinned, enclave image workflow manual and least privilege")
