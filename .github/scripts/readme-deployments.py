#!/usr/bin/env python3
"""README "Contracts" table == app/deployments/<chainId>.json (the one deploy record, written by deploy.sh).

  python3 -I .github/scripts/readme-deployments.py            check (ci-local and CI); exit 1 on any difference
  python3 -I .github/scripts/readme-deployments.py --write    rewrite the README table from the record (after a deploy)
  --check                                             the same as no flag (kept for CI callers)
  --root DIR                                          repo root (tests use a scratch copy)

The table sits between <!-- contracts:99901:start --> and <!-- contracts:99901:end --> markers. Before the deploy there
is no record: the table (if the block exists yet) must hold only the "Not deployed yet" row, and the check passes and
says so. With a record, a missing block fails. After the deploy the table must list every address in the record, in the record's order, with its
explorer and Sourcify links, and nothing else.
"""
import json
import os
import re
import sys

CHAINS = {99901: ("Elysium", "https://elysium.kinetiq.xyz/explorer")}
SOURCIFY = "https://repo.sourcify.dev"
HEADER = "| Chain | Contract | Address | Explorer | Sourcify |\n|---|---|---|---|---|\n"


def markers(cid):
    return f"<!-- contracts:{cid}:start -->", f"<!-- contracts:{cid}:end -->"


def render(cid, record):
    name, explorer = CHAINS[cid]
    if record is None:
        return HEADER + f"| {name} ({cid}) | Not deployed yet | | | |\n"
    rows = []
    for contract, addr in record["addresses"].items():
        rows.append(f"| {name} ({cid}) | `{contract}` | `{addr}` | [explorer]({explorer}/address/{addr}) "
                    f"| [Sourcify]({SOURCIFY}/{cid}/{addr}) |")
    return HEADER + "\n".join(rows) + "\n"


def load_record(root, cid):
    p = os.path.join(root, "app", "deployments", f"{cid}.json")
    if not os.path.exists(p):
        return None
    with open(p) as f:
        rec = json.load(f)
    if rec.get("chainId") != cid:
        raise SystemExit(f"app/deployments/{cid}.json names chain {rec.get('chainId')}")
    for k, a in rec.get("addresses", {}).items():
        if not re.fullmatch(r"0x[0-9a-fA-F]{40}", a):
            raise SystemExit(f"app/deployments/{cid}.json: {k} is not an address: {a}")
    return rec


def main(argv):
    root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
    if "--root" in argv:
        root = os.path.abspath(argv[argv.index("--root") + 1])
    write = "--write" in argv
    readme_path = os.path.join(root, "README.md")
    with open(readme_path) as f:
        readme = f.read()
    bad = 0
    for cid in CHAINS:
        start, end = markers(cid)
        m = re.search(re.escape(start) + r"\n(.*?)" + re.escape(end), readme, re.S)
        rec = load_record(root, cid)
        if not m:
            if rec is None and not write:
                print(f"no deploy record for {cid} yet (pre-deploy) and README.md has no {start} block yet: nothing to compare")
            else:
                print(f"README.md has no {start} ... {end} block; add it under the Contracts or Deployment section, "
                      "then run python3 .github/scripts/readme-deployments.py --write")
                bad += 1
            continue
        want = render(cid, rec)
        if write:
            readme = readme[:m.start(1)] + want + readme[m.end(1):]
            print(f"wrote the {cid} table ({'not deployed yet' if rec is None else str(len(rec['addresses'])) + ' contracts'})")
            continue
        have = m.group(1)
        if rec is None:
            stray = re.findall(r"0x[0-9a-fA-F]{40}", have)
            if stray or have != want:
                print(f"no deploy record for {cid}, but the README table is not the pre-deploy row: {stray or have!r}")
                bad += 1
            else:
                print(f"no deploy record for {cid} yet (pre-deploy): README shows \"Not deployed yet\"; nothing to compare")
            continue
        have_addrs = re.findall(r"`(0x[0-9a-fA-F]{40})`", have)
        want_addrs = list(rec["addresses"].values())
        if have != want:
            missing = [a for a in want_addrs if a not in have_addrs]
            extra = [a for a in have_addrs if a not in want_addrs]
            print(f"README {cid} table differs from app/deployments/{cid}.json"
                  f" (missing {missing or 'none'}, not in the record {extra or 'none'});"
                  " run python3 .github/scripts/readme-deployments.py --write")
            bad += 1
        else:
            print(f"README {cid} table matches app/deployments/{cid}.json ({len(want_addrs)} addresses)")
    if write:
        with open(readme_path, "w") as f:
            f.write(readme)
        return 0
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
